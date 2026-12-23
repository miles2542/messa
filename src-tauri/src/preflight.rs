//! Fast, proxy-aware DNS/TCP preflight check so Messa lands cleanly on its
//! local offline screen (`ui/index.html`) instead of WebView2's raw error page
//! when launching or retrying without connectivity.

use std::{
    io::{BufRead, BufReader, Write},
    net::{SocketAddr, TcpStream, ToSocketAddrs},
    sync::mpsc,
    time::{Duration, Instant},
};

use tauri::Url;

/// Maximum time to wait for the startup preflight probe before routing to the
/// offline screen. Online DNS+TCP runs in parallel with WebView2 creation and
/// typically completes in 5-60 ms.
pub const INITIAL_TIMEOUT: Duration = Duration::from_millis(1500);

/// Maximum time for an explicit or automatic retry from `ui/index.html`.
pub const RETRY_TIMEOUT: Duration = Duration::from_millis(2500);

const MAX_RESOLVED_ADDRS: usize = 4;

/// Resolved network probe target for a given destination URL and proxy config.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ProbeTarget {
    /// Direct DNS lookup + TCP connect to `(host, port)`.
    Direct { host: String, port: u16 },
    /// Probe through an HTTP proxy (`CONNECT` for `https`, `HEAD` for `http`).
    HttpProxy {
        proxy_host: String,
        proxy_port: u16,
        target_url: Url,
        target_host: String,
        target_port: u16,
    },
    /// Probe a non-HTTP proxy (e.g. SOCKS) via TCP connect to the proxy endpoint.
    TcpProxy { proxy_host: String, proxy_port: u16 },
    /// Dynamic PAC/auto-config proxy or non-network URL: let WebView2 decide.
    Bypass,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct SystemProxy {
    server: Option<String>,
    override_list: Option<String>,
    auto_config_url: Option<String>,
}

/// Handle for the overlapping startup preflight probe on Windows.
#[cfg(windows)]
pub struct InitialProbe {
    rx: mpsc::Receiver<bool>,
    started_at: Instant,
}

#[cfg(windows)]
impl InitialProbe {
    pub fn try_recv(&self) -> Result<bool, mpsc::TryRecvError> {
        self.rx.try_recv()
    }

    pub fn wait_remaining(self) -> bool {
        let remaining = INITIAL_TIMEOUT.saturating_sub(self.started_at.elapsed());
        if remaining.is_zero() {
            return self.rx.try_recv().unwrap_or(false);
        }
        self.rx.recv_timeout(remaining).unwrap_or(false)
    }
}

/// Starts the initial startup preflight on a background thread so DNS/TCP
/// overlaps with WebView2 creation (zero online startup overhead).
#[cfg(windows)]
pub fn spawn_initial_probe() -> InitialProbe {
    let started_at = Instant::now();
    let target = resolve_current_target();
    let (tx, rx) = mpsc::channel();
    if matches!(target, ProbeTarget::Bypass) {
        let _ = tx.send(true);
        return InitialProbe { rx, started_at };
    }
    std::thread::spawn(move || {
        let reachable = execute_probe(&target, INITIAL_TIMEOUT);
        let _ = tx.send(reachable);
    });
    InitialProbe { rx, started_at }
}

/// Checks whether Messenger's target endpoint (or active proxy) is reachable.
pub fn is_reachable(timeout: Duration) -> bool {
    let target = resolve_current_target();
    probe_target(&target, timeout)
}

/// Called by `ui/index.html` for manual and automatic offline retries.
#[tauri::command]
pub async fn check_connection() -> bool {
    tauri::async_runtime::spawn_blocking(|| is_reachable(RETRY_TIMEOUT))
        .await
        .unwrap_or(false)
}

fn resolve_current_target() -> ProbeTarget {
    let target_url = crate::webview::messages_url();
    #[cfg(debug_assertions)]
    let explicit_proxy = crate::probe::proxy_url();
    #[cfg(not(debug_assertions))]
    let explicit_proxy: Option<Url> = None;
    let sys_proxy = read_system_proxy();
    resolve_target_with(
        &target_url,
        explicit_proxy.as_ref(),
        |key| std::env::var(key).ok(),
        sys_proxy.as_ref(),
    )
}

fn resolve_target_with<F>(
    target_url: &Url,
    explicit_proxy: Option<&Url>,
    env_lookup: F,
    sys_proxy: Option<&SystemProxy>,
) -> ProbeTarget
where
    F: Fn(&str) -> Option<String>,
{
    let Some(target_host) = target_url.host_str().map(str::to_owned) else {
        return ProbeTarget::Bypass;
    };
    let Some(target_port) = target_url.port_or_known_default() else {
        return ProbeTarget::Bypass;
    };

    // 1. Explicit debug proxy (`MESSA_PROXY`): always honored (including loopback
    //    in synthetic mode where WebView2 sets `--proxy-bypass-list=<-loopback>`).
    if let Some(proxy) = explicit_proxy {
        return proxy_url_to_target(proxy, target_url, target_host, target_port);
    }

    // 2. Environment proxy (`HTTPS_PROXY`/`HTTP_PROXY`/`ALL_PROXY`), respecting
    //    `NO_PROXY` and Chromium's default loopback bypass.
    if !is_loopback_host(&target_host) {
        let no_proxy = env_lookup("NO_PROXY").or_else(|| env_lookup("no_proxy"));
        let env_bypassed = no_proxy
            .as_deref()
            .is_some_and(|list| host_matches_bypass_list(&target_host, list));
        if !env_bypassed {
            let env_proxy = env_proxy_for_scheme(target_url.scheme(), &env_lookup);
            if let Some(proxy) = env_proxy {
                return proxy_url_to_target(&proxy, target_url, target_host, target_port);
            }
        }
    }

    // 3. Windows system proxy (Registry Internet Settings).
    if let Some(sys) = sys_proxy {
        if sys
            .auto_config_url
            .as_deref()
            .is_some_and(|s| !s.trim().is_empty())
        {
            return ProbeTarget::Bypass;
        }
        if let Some(server) = sys.server.as_deref().filter(|s| !s.trim().is_empty()) {
            let bypassed = is_loopback_host(&target_host)
                || sys
                    .override_list
                    .as_deref()
                    .is_some_and(|list| host_matches_bypass_list(&target_host, list));
            if !bypassed {
                if let Some(proxy) = parse_windows_proxy_server(server, target_url.scheme()) {
                    return proxy_url_to_target(&proxy, target_url, target_host, target_port);
                }
                return ProbeTarget::Bypass;
            }
        }
    }

    ProbeTarget::Direct {
        host: target_host,
        port: target_port,
    }
}

fn proxy_url_to_target(
    proxy: &Url,
    target_url: &Url,
    target_host: String,
    target_port: u16,
) -> ProbeTarget {
    let Some(proxy_host) = proxy.host_str().map(str::to_owned) else {
        return ProbeTarget::Bypass;
    };
    let Some(proxy_port) = proxy.port_or_known_default() else {
        return ProbeTarget::Bypass;
    };
    match proxy.scheme() {
        // Only plaintext HTTP proxies accept raw HTTP CONNECT/HEAD over TcpStream.
        // HTTPS (TLS-to-proxy) and SOCKS proxies fall back to TCP reachability.
        "http" => ProbeTarget::HttpProxy {
            proxy_host,
            proxy_port,
            target_url: target_url.clone(),
            target_host,
            target_port,
        },
        _ => ProbeTarget::TcpProxy {
            proxy_host,
            proxy_port,
        },
    }
}

fn env_proxy_for_scheme<F>(scheme: &str, env_lookup: &F) -> Option<Url>
where
    F: Fn(&str) -> Option<String>,
{
    let keys: &[&str] = match scheme {
        "https" => &[
            "HTTPS_PROXY",
            "https_proxy",
            "ALL_PROXY",
            "all_proxy",
            "HTTP_PROXY",
            "http_proxy",
        ],
        _ => &["HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"],
    };
    for key in keys {
        if let Some(raw) = env_lookup(key) {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                continue;
            }
            if let Some(url) = parse_proxy_entry(trimmed, "http") {
                return Some(url);
            }
        }
    }
    None
}

fn parse_proxy_entry(raw: &str, default_scheme: &str) -> Option<Url> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.contains("://") {
        Url::parse(trimmed).ok()
    } else {
        Url::parse(&format!("{default_scheme}://{trimmed}")).ok()
    }
}

/// Parses Windows `ProxyServer` registry strings: either `host:port` or
/// semicolon-separated `scheme=host:port` pairs (`https=...;http=...;socks=...`).
fn parse_windows_proxy_server(raw: &str, target_scheme: &str) -> Option<Url> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if !trimmed.contains('=') {
        return parse_proxy_entry(trimmed, "http");
    }
    let mut exact = None;
    let mut http_fallback = None;
    let mut socks_fallback = None;
    for part in trimmed.split(';') {
        let Some((scheme, addr)) = part.split_once('=') else {
            continue;
        };
        let scheme = scheme.trim().to_ascii_lowercase();
        let addr = addr.trim();
        if addr.is_empty() {
            continue;
        }
        if scheme == target_scheme {
            exact = parse_proxy_entry(addr, "http");
        } else if scheme == "http" && http_fallback.is_none() {
            http_fallback = parse_proxy_entry(addr, "http");
        } else if scheme == "socks" && socks_fallback.is_none() {
            socks_fallback = parse_proxy_entry(addr, "socks5");
        }
    }
    exact.or(http_fallback).or(socks_fallback)
}

fn is_loopback_host(host: &str) -> bool {
    let normalized = host.trim_matches(['[', ']']);
    normalized.eq_ignore_ascii_case("localhost")
        || normalized == "127.0.0.1"
        || normalized == "::1"
        || normalized.starts_with("127.")
}

fn host_matches_bypass_list(host: &str, list: &str) -> bool {
    let host_lower = host.trim_matches(['[', ']']).to_ascii_lowercase();
    for entry in list.split([',', ';']) {
        let pat = entry.trim().to_ascii_lowercase();
        if pat.is_empty() {
            continue;
        }
        if pat == "*" {
            return true;
        }
        if pat == "<local>" {
            if !host_lower.contains('.') || is_loopback_host(&host_lower) {
                return true;
            }
            continue;
        }
        let pat = pat.split_once("://").map_or(pat.as_str(), |(_, rest)| rest);
        let pat = pat.split('/').next().unwrap_or(pat);
        let pat = if let Some(rest) = pat.strip_prefix('[') {
            rest.split_once(']').map_or(rest, |(h, _)| h)
        } else if pat.matches(':').count() == 1 {
            pat.split_once(':').map_or(pat, |(h, _)| h)
        } else {
            pat
        };
        let pat = pat.trim_start_matches('*');
        if pat.is_empty() {
            continue;
        }
        if let Some(suffix) = pat.strip_prefix('.') {
            if !suffix.is_empty()
                && (host_lower == suffix || host_lower.ends_with(&format!(".{suffix}")))
            {
                return true;
            }
        } else if host_lower == pat || host_lower.ends_with(&format!(".{pat}")) {
            return true;
        }
    }
    false
}

/// Runs the resolved probe on a worker thread with a strict wall-clock cap so
/// a hanging DNS resolver can never stall startup or retry.
pub fn probe_target(target: &ProbeTarget, timeout: Duration) -> bool {
    if matches!(target, ProbeTarget::Bypass) {
        return true;
    }
    let target = target.clone();
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let ok = execute_probe(&target, timeout);
        let _ = tx.send(ok);
    });
    rx.recv_timeout(timeout).unwrap_or(false)
}

fn execute_probe(target: &ProbeTarget, timeout: Duration) -> bool {
    let deadline = Instant::now() + timeout;
    match target {
        ProbeTarget::Bypass => true,
        ProbeTarget::Direct { host, port }
        | ProbeTarget::TcpProxy {
            proxy_host: host,
            proxy_port: port,
        } => connect_first_reachable(host, *port, deadline).is_some(),
        ProbeTarget::HttpProxy {
            proxy_host,
            proxy_port,
            target_url,
            target_host,
            target_port,
        } => probe_via_http_proxy(
            proxy_host,
            *proxy_port,
            target_url,
            target_host,
            *target_port,
            deadline,
        ),
    }
}

fn select_balanced_addrs<I>(addrs: I) -> Vec<SocketAddr>
where
    I: IntoIterator<Item = SocketAddr>,
{
    let mut v4 = Vec::new();
    let mut v6 = Vec::new();
    for addr in addrs {
        match addr {
            SocketAddr::V4(_) if v4.len() < MAX_RESOLVED_ADDRS => v4.push(addr),
            SocketAddr::V6(_) if v6.len() < MAX_RESOLVED_ADDRS => v6.push(addr),
            _ => {}
        }
        if v4.len() >= MAX_RESOLVED_ADDRS && v6.len() >= MAX_RESOLVED_ADDRS {
            break;
        }
    }
    let mut out = Vec::with_capacity(MAX_RESOLVED_ADDRS);
    let mut i = 0;
    while out.len() < MAX_RESOLVED_ADDRS && (i < v4.len() || i < v6.len()) {
        if let Some(&addr) = v6.get(i) {
            out.push(addr);
            if out.len() >= MAX_RESOLVED_ADDRS {
                break;
            }
        }
        if let Some(&addr) = v4.get(i) {
            out.push(addr);
        }
        i += 1;
    }
    out
}

fn connect_addrs(addrs: &[SocketAddr], deadline: Instant) -> Option<TcpStream> {
    for (idx, addr) in addrs.iter().enumerate() {
        let remaining = deadline.checked_duration_since(Instant::now())?;
        if remaining.is_zero() {
            return None;
        }
        let left = (addrs.len() - idx) as u32;
        let attempt_timeout = (remaining / left).max(Duration::from_millis(1));
        if let Ok(stream) = TcpStream::connect_timeout(addr, attempt_timeout) {
            return Some(stream);
        }
    }
    None
}

fn connect_first_reachable(host: &str, port: u16, deadline: Instant) -> Option<TcpStream> {
    let addrs = select_balanced_addrs((host, port).to_socket_addrs().ok()?);
    connect_addrs(&addrs, deadline)
}

fn probe_via_http_proxy(
    proxy_host: &str,
    proxy_port: u16,
    target_url: &Url,
    target_host: &str,
    target_port: u16,
    deadline: Instant,
) -> bool {
    let Some(mut stream) = connect_first_reachable(proxy_host, proxy_port, deadline) else {
        return false;
    };
    let Some(remaining) = deadline.checked_duration_since(Instant::now()) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(remaining));
    let _ = stream.set_write_timeout(Some(remaining));

    let host_header = if target_host.contains(':') && !target_host.starts_with('[') {
        format!("[{target_host}]")
    } else {
        target_host.to_owned()
    };

    let is_https = target_url.scheme() == "https";
    let request = if is_https {
        format!(
            "CONNECT {host_header}:{target_port} HTTP/1.1\r\nHost: {host_header}:{target_port}\r\n\r\n"
        )
    } else {
        format!(
            "HEAD {} HTTP/1.1\r\nHost: {host_header}:{target_port}\r\nConnection: close\r\n\r\n",
            target_url.as_str()
        )
    };

    if stream.write_all(request.as_bytes()).is_err() || stream.flush().is_err() {
        return false;
    }

    let mut reader = BufReader::new(stream);
    let mut status_line = String::new();
    if reader.read_line(&mut status_line).is_err() {
        return false;
    }
    let Some(code) = parse_http_status_code(&status_line) else {
        return false;
    };
    if is_https {
        // 2xx = tunnel established; 407 = proxy reachable but requires auth (WebView2 handles it).
        (200..300).contains(&code) || code == 407
    } else {
        // 502/503/504 = upstream or proxy unavailable; other HTTP statuses prove reachability.
        !matches!(code, 502..=504)
    }
}

fn parse_http_status_code(status_line: &str) -> Option<u16> {
    let mut parts = status_line.split_whitespace();
    let proto = parts.next()?;
    if !proto.starts_with("HTTP/") {
        return None;
    }
    parts.next()?.parse::<u16>().ok()
}

#[cfg(windows)]
fn read_system_proxy() -> Option<SystemProxy> {
    use windows_sys::Win32::{
        Foundation::ERROR_SUCCESS,
        System::Registry::{
            RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY, HKEY_CURRENT_USER, KEY_READ,
            REG_DWORD, REG_EXPAND_SZ, REG_SZ,
        },
    };

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(Some(0)).collect()
    }

    unsafe fn query_dword(hkey: HKEY, name: &str) -> Option<u32> {
        let name_w = wide(name);
        let mut kind = 0u32;
        let mut val = 0u32;
        let mut size = std::mem::size_of::<u32>() as u32;
        let status = RegQueryValueExW(
            hkey,
            name_w.as_ptr(),
            std::ptr::null(),
            &mut kind,
            (&mut val as *mut u32).cast::<u8>(),
            &mut size,
        );
        (status == ERROR_SUCCESS && kind == REG_DWORD).then_some(val)
    }

    unsafe fn query_string(hkey: HKEY, name: &str) -> Option<String> {
        let name_w = wide(name);
        let mut kind = 0u32;
        let mut size = 0u32;
        let status = RegQueryValueExW(
            hkey,
            name_w.as_ptr(),
            std::ptr::null(),
            &mut kind,
            std::ptr::null_mut(),
            &mut size,
        );
        if status != ERROR_SUCCESS || size == 0 || (kind != REG_SZ && kind != REG_EXPAND_SZ) {
            return None;
        }
        let mut buf = vec![0u16; (size as usize).div_ceil(2)];
        let status = RegQueryValueExW(
            hkey,
            name_w.as_ptr(),
            std::ptr::null(),
            &mut kind,
            buf.as_mut_ptr().cast::<u8>(),
            &mut size,
        );
        if status != ERROR_SUCCESS {
            return None;
        }
        let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        let text = String::from_utf16_lossy(&buf[..len]).trim().to_owned();
        (!text.is_empty()).then_some(text)
    }

    let subkey = wide(r"Software\Microsoft\Windows\CurrentVersion\Internet Settings");
    let mut hkey: HKEY = std::ptr::null_mut();
    unsafe {
        if RegOpenKeyExW(HKEY_CURRENT_USER, subkey.as_ptr(), 0, KEY_READ, &mut hkey)
            != ERROR_SUCCESS
        {
            return None;
        }
        let auto_config_url = query_string(hkey, "AutoConfigURL");
        let enabled = query_dword(hkey, "ProxyEnable").unwrap_or(0) != 0;
        let server = if enabled {
            query_string(hkey, "ProxyServer")
        } else {
            None
        };
        let override_list = if enabled {
            query_string(hkey, "ProxyOverride")
        } else {
            None
        };
        RegCloseKey(hkey);
        if auto_config_url.is_none() && server.is_none() {
            None
        } else {
            Some(SystemProxy {
                server,
                override_list,
                auto_config_url,
            })
        }
    }
}

#[cfg(not(windows))]
fn read_system_proxy() -> Option<SystemProxy> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    fn url(s: &str) -> Url {
        Url::parse(s).unwrap()
    }

    #[test]
    fn resolves_direct_target_without_proxy() {
        let target = resolve_target_with(
            &url("https://www.facebook.com/messages/"),
            None,
            |_| None,
            None,
        );
        assert_eq!(
            target,
            ProbeTarget::Direct {
                host: "www.facebook.com".into(),
                port: 443,
            }
        );
    }

    #[test]
    fn resolves_loopback_test_url_directly() {
        let target = resolve_target_with(
            &url("http://127.0.0.1:45123/messages/"),
            None,
            |k| (k == "HTTP_PROXY").then(|| "http://10.0.0.1:8080".into()),
            None,
        );
        assert_eq!(
            target,
            ProbeTarget::Direct {
                host: "127.0.0.1".into(),
                port: 45123,
            }
        );
    }

    #[test]
    fn explicit_messa_proxy_overrides_loopback_bypass() {
        let test_url = url("http://127.0.0.1:45123/messages/");
        let proxy = url("http://127.0.0.1:49999");
        let target = resolve_target_with(&test_url, Some(&proxy), |_| None, None);
        assert_eq!(
            target,
            ProbeTarget::HttpProxy {
                proxy_host: "127.0.0.1".into(),
                proxy_port: 49999,
                target_url: test_url,
                target_host: "127.0.0.1".into(),
                target_port: 45123,
            }
        );
    }

    #[test]
    fn env_proxy_respects_no_proxy() {
        let target = resolve_target_with(
            &url("https://www.facebook.com/messages/"),
            None,
            |k| match k {
                "HTTPS_PROXY" => Some("http://proxy.corp:8080".into()),
                "NO_PROXY" => Some("localhost,.facebook.com".into()),
                _ => None,
            },
            None,
        );
        assert_eq!(
            target,
            ProbeTarget::Direct {
                host: "www.facebook.com".into(),
                port: 443,
            }
        );
    }

    #[test]
    fn windows_system_proxy_parses_per_scheme_and_pac_bypasses() {
        let sys = SystemProxy {
            server: Some("http=10.0.0.2:8080;https=10.0.0.3:8443".into()),
            override_list: Some("*.internal;<local>".into()),
            auto_config_url: None,
        };
        let target_url = url("https://www.facebook.com/messages/");
        let target = resolve_target_with(&target_url, None, |_| None, Some(&sys));
        assert_eq!(
            target,
            ProbeTarget::HttpProxy {
                proxy_host: "10.0.0.3".into(),
                proxy_port: 8443,
                target_url,
                target_host: "www.facebook.com".into(),
                target_port: 443,
            }
        );

        let pac = SystemProxy {
            server: None,
            override_list: None,
            auto_config_url: Some("http://corp.local/proxy.pac".into()),
        };
        assert_eq!(
            resolve_target_with(
                &url("https://www.facebook.com/messages/"),
                None,
                |_| None,
                Some(&pac)
            ),
            ProbeTarget::Bypass
        );
    }

    #[test]
    fn parses_http_status_lines() {
        assert_eq!(
            parse_http_status_code("HTTP/1.1 200 Connection Established\r\n"),
            Some(200)
        );
        assert_eq!(
            parse_http_status_code("HTTP/1.1 503 Service Unavailable\r\n"),
            Some(503)
        );
        assert_eq!(parse_http_status_code("not-http"), None);
    }

    #[test]
    fn detects_reachable_and_refused_loopback_ports() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let accept_handle = std::thread::spawn(move || {
            let _ = listener.accept();
        });

        let reachable = probe_target(
            &ProbeTarget::Direct {
                host: "127.0.0.1".into(),
                port,
            },
            Duration::from_millis(500),
        );
        assert!(reachable, "listening loopback port should be reachable");
        let _ = accept_handle.join();

        // Bind and drop to obtain a refused loopback port.
        let closed_port = {
            let tmp = TcpListener::bind("127.0.0.1:0").unwrap();
            tmp.local_addr().unwrap().port()
        };
        let unreachable = probe_target(
            &ProbeTarget::Direct {
                host: "127.0.0.1".into(),
                port: closed_port,
            },
            Duration::from_millis(500),
        );
        assert!(!unreachable, "closed loopback port should be unreachable");
    }

    #[test]
    fn enforces_timeout_on_stalled_http_proxy() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = std::thread::spawn(move || {
            if let Ok((_sock, _)) = listener.accept() {
                // Hold connection open without replying so probe must time out.
                std::thread::sleep(Duration::from_millis(700));
            }
        });

        let start = Instant::now();
        let ok = probe_target(
            &ProbeTarget::HttpProxy {
                proxy_host: "127.0.0.1".into(),
                proxy_port: port,
                target_url: url("https://www.facebook.com/messages/"),
                target_host: "www.facebook.com".into(),
                target_port: 443,
            },
            Duration::from_millis(200),
        );
        let elapsed = start.elapsed();
        assert!(!ok, "stalled proxy must time out as unreachable");
        assert!(
            elapsed < Duration::from_millis(600),
            "timeout was not enforced promptly: {elapsed:?}"
        );
        let _ = server.join();
    }

    #[test]
    fn http_proxy_probe_distinguishes_ok_vs_503_cut() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = std::thread::spawn(move || {
            for response in [
                "HTTP/1.1 200 Connection Established\r\n\r\n",
                "HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n",
            ] {
                if let Ok((mut sock, _)) = listener.accept() {
                    let mut reader = BufReader::new(sock.try_clone().unwrap());
                    let mut line = String::new();
                    let _ = reader.read_line(&mut line);
                    let _ = sock.write_all(response.as_bytes());
                }
            }
        });

        let target = ProbeTarget::HttpProxy {
            proxy_host: "127.0.0.1".into(),
            proxy_port: port,
            target_url: url("https://www.facebook.com/messages/"),
            target_host: "www.facebook.com".into(),
            target_port: 443,
        };
        assert!(probe_target(&target, Duration::from_millis(500)));
        assert!(!probe_target(&target, Duration::from_millis(500)));
        let _ = server.join();
    }

    #[test]
    fn https_proxy_uses_tcp_probe_not_plaintext_connect() {
        let target = resolve_target_with(
            &url("https://www.facebook.com/messages/"),
            None,
            |k| (k == "HTTPS_PROXY").then(|| "https://proxy.corp:8443".into()),
            None,
        );
        assert_eq!(
            target,
            ProbeTarget::TcpProxy {
                proxy_host: "proxy.corp".into(),
                proxy_port: 8443,
            }
        );
    }

    #[test]
    fn bypass_list_handles_ipv6_brackets_ports_and_schemes() {
        assert!(host_matches_bypass_list("::1", "[::1]:8080"));
        assert!(host_matches_bypass_list("[::1]", "::1"));
        assert!(host_matches_bypass_list(
            "www.facebook.com",
            "https://*.facebook.com:443/messages"
        ));
        assert!(!host_matches_bypass_list("www.facebook.com", "*:443"));
    }

    #[test]
    fn balanced_addrs_interleaves_ipv6_and_ipv4_and_falls_back() {
        let v6_1: SocketAddr = "[2001:db8::1]:443".parse().unwrap();
        let v6_2: SocketAddr = "[2001:db8::2]:443".parse().unwrap();
        let v6_3: SocketAddr = "[2001:db8::3]:443".parse().unwrap();
        let v6_4: SocketAddr = "[2001:db8::4]:443".parse().unwrap();
        let v4_1: SocketAddr = "192.0.2.1:443".parse().unwrap();
        let selected = select_balanced_addrs([v6_1, v6_2, v6_3, v6_4, v4_1]);
        assert_eq!(selected, vec![v6_1, v4_1, v6_2, v6_3]);

        // Verify fallback to second address when first address refuses.
        let closed_addr = {
            let tmp = TcpListener::bind("127.0.0.1:0").unwrap();
            tmp.local_addr().unwrap()
        };
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let open_addr = listener.local_addr().unwrap();
        let accept_handle = std::thread::spawn(move || {
            let _ = listener.accept();
        });
        let stream = connect_addrs(
            &[closed_addr, open_addr],
            Instant::now() + Duration::from_millis(500),
        );
        assert!(
            stream.is_some(),
            "should fall back to reachable second addr"
        );
        let _ = accept_handle.join();
    }
}

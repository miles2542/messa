//! Bounded, SSRF-safe Open Graph metadata and thumbnail fetcher for E2EE link previews.
use std::{
    collections::HashMap,
    io,
    net::{IpAddr, Ipv4Addr, Ipv6Addr},
    sync::{Arc, Mutex, OnceLock},
    time::{Duration, Instant},
};

use base64::{engine::general_purpose::STANDARD as BASE64_STANDARD, Engine as _};
use reqwest::{
    dns::{Addrs, Name, Resolve, Resolving},
    header::{ACCEPT, ACCEPT_LANGUAGE, CONTENT_TYPE, LOCATION},
    redirect::Policy,
    Client, Response,
};
use serde::Serialize;
use tauri::{Runtime, Url, WebviewWindow};
use tokio::sync::{watch, Semaphore};

const MAX_REDIRECTS: usize = 5;
const MAX_HTML_BYTES: usize = 128 * 1024;
const MAX_IMAGE_BYTES: usize = 2_621_440; // 2.5 MiB
const MIN_IMAGE_BYTES: usize = 100;
const CONNECT_TIMEOUT: Duration = Duration::from_millis(1500);
const HTML_TIMEOUT: Duration = Duration::from_millis(3000);
const IMAGE_TIMEOUT: Duration = Duration::from_millis(2000);
const CACHE_CAPACITY: usize = 64;
// Cap retained cache memory at 24 MiB (~7 max-size 3.33 MiB base64 images or 64 typical cards),
// down from ~213 MiB worst-case under the entry-count cap alone.
const CACHE_MAX_BYTES: usize = 24 * 1024 * 1024;
const CACHE_POSITIVE_TTL: Duration = Duration::from_secs(300);
const CACHE_NEGATIVE_TTL: Duration = Duration::from_secs(30);
const CACHE_SWEEP_INTERVAL: Duration = CACHE_NEGATIVE_TTL;
const MAX_CONCURRENT_FETCHES: usize = 4;
const MAX_TITLE_CHARS: usize = 200;
const MAX_SUBTITLE_CHARS: usize = 280;

const USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36";
const APP_USER_AGENT: &str = "Messa/1.0 (+https://github.com/miles2542/messa)";

const BLOCKED_META_HOSTS: &[&str] = &[
    "facebook.com",
    "messenger.com",
    "fb.com",
    "fbcdn.net",
    "fbsbx.com",
];

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OgPreviewResult {
    pub url: String,
    pub title: String,
    pub subtitle: Option<String>,
    pub image_url: Option<String>,
    pub image_base64: Option<String>,
    pub image_mime: Option<String>,
}

struct CacheEntry {
    value: Option<OgPreviewResult>,
    expires_at: Instant,
    last_access: Instant,
    bytes: usize,
}

fn preview_payload_bytes(value: &Option<OgPreviewResult>) -> usize {
    match value {
        Some(preview) => preview
            .url
            .len()
            .saturating_add(preview.title.len())
            .saturating_add(preview.subtitle.as_deref().map_or(0, str::len))
            .saturating_add(preview.image_url.as_deref().map_or(0, str::len))
            .saturating_add(preview.image_base64.as_deref().map_or(0, str::len))
            .saturating_add(preview.image_mime.as_deref().map_or(0, str::len)),
        None => 0,
    }
}

fn entry_bytes(key: &str, value: &Option<OgPreviewResult>) -> usize {
    std::mem::size_of::<(String, CacheEntry)>()
        .saturating_add(key.len())
        .saturating_add(preview_payload_bytes(value))
}

#[derive(Default)]
struct PreviewCache {
    entries: HashMap<String, CacheEntry>,
    total_bytes: usize,
    last_sweep: Option<Instant>,
}

impl PreviewCache {
    #[inline]
    fn assert_invariants(&self) {
        debug_assert!(self.entries.len() <= CACHE_CAPACITY);
        debug_assert!(self.total_bytes <= CACHE_MAX_BYTES);
        debug_assert_eq!(
            self.total_bytes,
            self.entries
                .values()
                .map(|entry| entry.bytes)
                .sum::<usize>()
        );
        debug_assert_eq!(
            self.total_bytes,
            self.entries
                .iter()
                .map(|(k, entry)| entry_bytes(k, &entry.value))
                .sum::<usize>()
        );
    }

    fn sweep_expired(&mut self, now: Instant) {
        let mut removed_bytes = 0usize;
        self.entries.retain(|_, entry| {
            if entry.expires_at > now {
                true
            } else {
                removed_bytes = removed_bytes.saturating_add(entry.bytes);
                false
            }
        });
        self.total_bytes = self.total_bytes.saturating_sub(removed_bytes);
        self.last_sweep = Some(now);
        self.assert_invariants();
    }

    fn get(&mut self, key: &str, now: Instant) -> Option<Option<OgPreviewResult>> {
        let should_sweep = !self.entries.is_empty()
            && match self.last_sweep {
                Some(prev) => now.saturating_duration_since(prev) >= CACHE_SWEEP_INTERVAL,
                None => true,
            };
        if should_sweep {
            self.sweep_expired(now);
        }
        if let Some(entry) = self.entries.get_mut(key) {
            if entry.expires_at > now {
                entry.last_access = now;
                return Some(entry.value.clone());
            }
            if let Some(removed) = self.entries.remove(key) {
                self.total_bytes = self.total_bytes.saturating_sub(removed.bytes);
            }
            self.assert_invariants();
        }
        None
    }

    fn insert(&mut self, key: String, value: Option<OgPreviewResult>, now: Instant) {
        self.sweep_expired(now);

        let new_bytes = entry_bytes(&key, &value);
        if new_bytes > CACHE_MAX_BYTES {
            // Drop any stale entry for the same key without evicting unrelated cached previews.
            if let Some(old) = self.entries.remove(&key) {
                self.total_bytes = self.total_bytes.saturating_sub(old.bytes);
            }
            self.assert_invariants();
            return;
        }

        if let Some(old) = self.entries.remove(&key) {
            self.total_bytes = self.total_bytes.saturating_sub(old.bytes);
        }

        while self.entries.len() >= CACHE_CAPACITY
            || self.total_bytes.saturating_add(new_bytes) > CACHE_MAX_BYTES
        {
            let Some(lru_key) = self
                .entries
                .iter()
                .min_by_key(|(_, entry)| entry.last_access)
                .map(|(k, _)| k.clone())
            else {
                break;
            };
            if let Some(removed) = self.entries.remove(&lru_key) {
                self.total_bytes = self.total_bytes.saturating_sub(removed.bytes);
            }
        }

        let ttl = if value.is_some() {
            CACHE_POSITIVE_TTL
        } else {
            CACHE_NEGATIVE_TTL
        };
        self.total_bytes = self.total_bytes.saturating_add(new_bytes);
        self.entries.insert(
            key,
            CacheEntry {
                value,
                expires_at: now + ttl,
                last_access: now,
                bytes: new_bytes,
            },
        );
        self.assert_invariants();
    }
}

type InflightReceiver = watch::Receiver<Option<Option<OgPreviewResult>>>;

static HTTP_CLIENT: OnceLock<Client> = OnceLock::new();
static PREVIEW_CACHE: OnceLock<Mutex<PreviewCache>> = OnceLock::new();
static INFLIGHT_MAP: OnceLock<Mutex<HashMap<String, InflightReceiver>>> = OnceLock::new();
static FETCH_SEMAPHORE: OnceLock<Semaphore> = OnceLock::new();

struct SsrfSafeResolver;

impl Resolve for SsrfSafeResolver {
    fn resolve(&self, name: Name) -> Resolving {
        let host = name.as_str().to_owned();
        Box::pin(async move {
            let addrs =
                tokio::time::timeout(CONNECT_TIMEOUT, tokio::net::lookup_host((host.as_str(), 0)))
                    .await
                    .map_err(|_| {
                        Box::new(io::Error::new(io::ErrorKind::TimedOut, "dns timeout"))
                            as Box<dyn std::error::Error + Send + Sync>
                    })?
                    .map_err(|err| Box::new(err) as Box<dyn std::error::Error + Send + Sync>)?;

            let mut validated = Vec::new();
            for addr in addrs {
                if !is_globally_routable_ip(addr.ip()) {
                    return Err(Box::new(io::Error::new(
                        io::ErrorKind::PermissionDenied,
                        "resolved to non-global ip",
                    ))
                        as Box<dyn std::error::Error + Send + Sync>);
                }
                validated.push(addr);
            }
            if validated.is_empty() {
                return Err(Box::new(io::Error::new(
                    io::ErrorKind::NotFound,
                    "dns returned no addresses",
                ))
                    as Box<dyn std::error::Error + Send + Sync>);
            }
            let iter: Addrs = Box::new(validated.into_iter());
            Ok(iter)
        })
    }
}

fn http_client() -> &'static Client {
    HTTP_CLIENT.get_or_init(|| {
        // Reuse the ring crypto provider already locked by tauri-plugin-updater.
        #[allow(deprecated)]
        let _ = rustls::crypto::ring::default_provider().install_default();
        Client::builder()
            .dns_resolver(Arc::new(SsrfSafeResolver))
            .redirect(Policy::none())
            .connect_timeout(CONNECT_TIMEOUT)
            .timeout(HTML_TIMEOUT)
            .user_agent(USER_AGENT)
            .build()
            .expect("reqwest client builds")
    })
}

fn preview_cache() -> &'static Mutex<PreviewCache> {
    PREVIEW_CACHE.get_or_init(|| Mutex::new(PreviewCache::default()))
}

fn inflight_map() -> &'static Mutex<HashMap<String, InflightReceiver>> {
    INFLIGHT_MAP.get_or_init(|| Mutex::new(HashMap::new()))
}

fn fetch_semaphore() -> &'static Semaphore {
    FETCH_SEMAPHORE.get_or_init(|| Semaphore::new(MAX_CONCURRENT_FETCHES))
}

struct InflightGuard {
    key: String,
    tx: Option<watch::Sender<Option<Option<OgPreviewResult>>>>,
}

impl InflightGuard {
    fn finish(mut self, result: Option<OgPreviewResult>) {
        if let Some(tx) = self.tx.take() {
            let _ = tx.send(Some(result));
        }
        if let Ok(mut map) = inflight_map().lock() {
            map.remove(&self.key);
        }
    }
}

impl Drop for InflightGuard {
    fn drop(&mut self) {
        if let Some(tx) = self.tx.take() {
            let _ = tx.send(Some(None));
        }
        if let Ok(mut map) = inflight_map().lock() {
            map.remove(&self.key);
        }
    }
}

#[tauri::command]
pub async fn fetch_og_preview<R: Runtime>(
    window: WebviewWindow<R>,
    url: String,
) -> Result<Option<OgPreviewResult>, String> {
    if window.label() != crate::MAIN_WINDOW {
        return Err("unauthorized window".into());
    }
    #[cfg(debug_assertions)]
    let allowed_origin = crate::test_env::active().map(|env| env.url.clone());
    #[cfg(not(debug_assertions))]
    let allowed_origin: Option<Url> = None;

    Ok(fetch_og_preview_cached(&url, allowed_origin.as_ref()).await)
}

async fn fetch_og_preview_cached(
    raw_url: &str,
    allowed_loopback_origin: Option<&Url>,
) -> Option<OgPreviewResult> {
    let parsed = parse_and_validate_url(raw_url, allowed_loopback_origin).ok()?;
    let cache_key = parsed.as_str().to_owned();

    if let Ok(mut cache) = preview_cache().lock() {
        if let Some(hit) = cache.get(&cache_key, Instant::now()) {
            return hit;
        }
    }

    let (guard, mut rx_wait) = {
        let mut map = inflight_map().lock().ok()?;
        if let Some(existing_rx) = map.get(&cache_key) {
            (None, Some(existing_rx.clone()))
        } else {
            let (tx, rx) = watch::channel(None);
            map.insert(cache_key.clone(), rx);
            (
                Some(InflightGuard {
                    key: cache_key.clone(),
                    tx: Some(tx),
                }),
                None,
            )
        }
    };

    if let Some(ref mut rx) = rx_wait {
        loop {
            if let Some(result) = rx.borrow().clone() {
                return result;
            }
            if rx.changed().await.is_err() {
                return None;
            }
        }
    }

    let guard = guard?;
    let _permit = fetch_semaphore().acquire().await.ok()?;
    let result = fetch_og_preview_uncached(&parsed, allowed_loopback_origin).await;

    if let Ok(mut cache) = preview_cache().lock() {
        cache.insert(cache_key, result.clone(), Instant::now());
    }
    guard.finish(result.clone());
    result
}

async fn fetch_og_preview_uncached(
    initial_url: &Url,
    allowed_loopback_origin: Option<&Url>,
) -> Option<OgPreviewResult> {
    let (final_url, html_bytes) = fetch_html_head(initial_url, allowed_loopback_origin).await?;
    let parsed_og = parse_og_from_head(&html_bytes, &final_url)?;

    let (image_base64, image_mime) = match parsed_og.image_url.as_deref() {
        Some(img_url) => fetch_image_base64(img_url, allowed_loopback_origin)
            .await
            .map_or((None, None), |(b64, mime)| (Some(b64), Some(mime))),
        None => (None, None),
    };

    Some(OgPreviewResult {
        url: parsed_og.url,
        title: parsed_og.title,
        subtitle: parsed_og.subtitle,
        image_url: parsed_og.image_url,
        image_base64,
        image_mime,
    })
}

fn is_meta_host(host: &str) -> bool {
    let normalized = host.trim_end_matches('.').to_ascii_lowercase();
    BLOCKED_META_HOSTS
        .iter()
        .any(|blocked| normalized == *blocked || normalized.ends_with(&format!(".{blocked}")))
}

fn parse_and_validate_url(
    raw: &str,
    allowed_loopback_origin: Option<&Url>,
) -> Result<Url, &'static str> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 2048 {
        return Err("invalid url length");
    }
    let mut url = Url::parse(trimmed).map_err(|_| "url parse error")?;
    url.set_fragment(None);
    match url.scheme() {
        "http" | "https" => {}
        _ => return Err("unsupported scheme"),
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("credentials not allowed");
    }
    let host = url.host_str().ok_or("missing host")?;
    if host.is_empty() {
        return Err("empty host");
    }
    if is_meta_host(host) {
        return Err("meta host skipped");
    }
    if let Ok(ip) = host.trim_matches(['[', ']']).parse::<IpAddr>() {
        if !is_allowed_loopback(&url, allowed_loopback_origin) && !is_globally_routable_ip(ip) {
            return Err("private ip literal");
        }
    }
    Ok(url)
}

fn is_allowed_loopback(url: &Url, allowed_loopback_origin: Option<&Url>) -> bool {
    allowed_loopback_origin.is_some_and(|allowed| url.origin() == allowed.origin())
}

fn is_globally_routable_v4(ip: Ipv4Addr) -> bool {
    let o = ip.octets();
    if ip.is_private()
        || ip.is_loopback()
        || ip.is_link_local()
        || ip.is_broadcast()
        || ip.is_documentation()
        || ip.is_unspecified()
        || ip.is_multicast()
    {
        return false;
    }
    // 0.0.0.0/8 ("This network")
    if o[0] == 0 {
        return false;
    }
    // 100.64.0.0/10 (CGNAT / Shared Address Space)
    if o[0] == 100 && (o[1] & 0b1100_0000) == 64 {
        return false;
    }
    // 192.0.0.0/24 (IETF Protocol Assignments)
    if o[0] == 192 && o[1] == 0 && o[2] == 0 {
        return false;
    }
    // 198.18.0.0/15 (Benchmarking)
    if o[0] == 198 && (o[1] & 0b1111_1110) == 18 {
        return false;
    }
    // 240.0.0.0/4 (Reserved for future use)
    if o[0] >= 240 {
        return false;
    }
    true
}

fn is_globally_routable_v6(ip: Ipv6Addr) -> bool {
    if let Some(v4) = ip.to_ipv4_mapped() {
        return is_globally_routable_v4(v4);
    }
    let segs = ip.segments();
    // Reject ::, ::1, and deprecated IPv4-compatible ::a.b.c.d prefixes.
    if segs[0..6] == [0, 0, 0, 0, 0, 0] {
        return false;
    }
    if ip.is_loopback() || ip.is_unspecified() || ip.is_multicast() {
        return false;
    }
    // fc00::/7 (Unique local)
    if (segs[0] & 0xfe00) == 0xfc00 {
        return false;
    }
    // fe80::/10 (Link-local) and fec0::/10 (Deprecated site-local)
    if (segs[0] & 0xffc0) == 0xfe80 || (segs[0] & 0xffc0) == 0xfec0 {
        return false;
    }
    // 2001:db8::/32 (Documentation)
    if segs[0] == 0x2001 && segs[1] == 0x0db8 {
        return false;
    }
    // 100::/64 (Discard-only)
    if segs[0] == 0x0100 && segs[1] == 0 && segs[2] == 0 && segs[3] == 0 {
        return false;
    }
    true
}

pub(crate) fn is_globally_routable_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_globally_routable_v4(v4),
        IpAddr::V6(v6) => is_globally_routable_v6(v6),
    }
}

async fn get_following_redirects(
    initial_url: &Url,
    accept_header: &str,
    request_timeout: Duration,
    allowed_loopback_origin: Option<&Url>,
) -> Option<(Url, Response)> {
    let client = http_client();
    let mut current = initial_url.clone();

    for _hop in 0..=MAX_REDIRECTS {
        let mut resp = client
            .get(current.as_str())
            .header(ACCEPT, accept_header)
            .header(ACCEPT_LANGUAGE, "en-US,en;q=0.9")
            .timeout(request_timeout)
            .send()
            .await
            .ok()?;

        // Sites such as Wikimedia reject spoofed browser UAs with 403/429 under bot-policy
        // checks; retry once with an honest client User-Agent.
        if matches!(resp.status().as_u16(), 403 | 429) {
            resp = client
                .get(current.as_str())
                .header(reqwest::header::USER_AGENT, APP_USER_AGENT)
                .header(ACCEPT, accept_header)
                .header(ACCEPT_LANGUAGE, "en-US,en;q=0.9")
                .timeout(request_timeout)
                .send()
                .await
                .ok()?;
        }

        if resp.status().is_redirection() {
            let loc = resp.headers().get(LOCATION)?.to_str().ok()?;
            let next_raw = current.join(loc).ok()?;
            current = parse_and_validate_url(next_raw.as_str(), allowed_loopback_origin).ok()?;
            continue;
        }

        if !resp.status().is_success() {
            return None;
        }
        return Some((current, resp));
    }

    None
}

async fn fetch_html_head(
    initial_url: &Url,
    allowed_loopback_origin: Option<&Url>,
) -> Option<(Url, Vec<u8>)> {
    let (final_url, mut resp) = get_following_redirects(
        initial_url,
        "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1",
        HTML_TIMEOUT,
        allowed_loopback_origin,
    )
    .await?;

    let ct = resp
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    if ct != "text/html" && ct != "application/xhtml+xml" {
        return None;
    }

    let mut buf = Vec::with_capacity(16 * 1024);
    while let Ok(Some(chunk)) = resp.chunk().await {
        let remaining = MAX_HTML_BYTES.saturating_sub(buf.len());
        if remaining == 0 {
            break;
        }
        let take = chunk.len().min(remaining);
        buf.extend_from_slice(&chunk[..take]);
        if find_head_end(&buf).is_some() || buf.len() >= MAX_HTML_BYTES {
            break;
        }
    }

    if buf.is_empty() {
        return None;
    }
    Some((final_url, buf))
}

fn find_ascii_case_insensitive(haystack: &[u8], needle_lower: &[u8]) -> Option<usize> {
    if needle_lower.is_empty() || haystack.len() < needle_lower.len() {
        return None;
    }
    haystack.windows(needle_lower.len()).position(|w| {
        w.iter()
            .zip(needle_lower)
            .all(|(a, b)| a.to_ascii_lowercase() == *b)
    })
}

fn starts_with_ascii_ci(haystack: &[u8], prefix_lower: &[u8]) -> bool {
    haystack.len() >= prefix_lower.len()
        && haystack[..prefix_lower.len()]
            .iter()
            .zip(prefix_lower)
            .all(|(a, b)| a.to_ascii_lowercase() == *b)
}

fn find_tag_close_bytes(s: &[u8]) -> Option<usize> {
    let mut quote: Option<u8> = None;
    for (idx, &b) in s.iter().enumerate() {
        match quote {
            Some(q) if b == q => quote = None,
            Some(_) => {}
            None if b == b'"' || b == b'\'' => quote = Some(b),
            None if b == b'>' => return Some(idx),
            None => {}
        }
    }
    None
}

fn skip_raw_text_element(buf: &[u8], after_open_tag: usize, close_tag_lower: &[u8]) -> usize {
    if let Some(rel) = find_ascii_case_insensitive(&buf[after_open_tag..], close_tag_lower) {
        let close_start = after_open_tag + rel;
        if let Some(end_rel) = find_tag_close_bytes(&buf[close_start..]) {
            return close_start + end_rel + 1;
        }
        return buf.len();
    }
    buf.len()
}

fn is_tag_boundary(b: Option<u8>) -> bool {
    matches!(
        b,
        None | Some(b'>') | Some(b'/') | Some(b' ') | Some(b'\t') | Some(b'\n') | Some(b'\r')
    )
}

fn find_head_end(buf: &[u8]) -> Option<usize> {
    let mut i = 0;
    while i < buf.len() {
        if buf[i] != b'<' {
            i += 1;
            continue;
        }
        if buf[i..].starts_with(b"<!--") {
            if let Some(end_rel) = find_ascii_case_insensitive(&buf[i + 4..], b"-->") {
                i += 4 + end_rel + 3;
                continue;
            }
            return None;
        }
        if starts_with_ascii_ci(&buf[i..], b"</head") && is_tag_boundary(buf.get(i + 6).copied()) {
            return Some(i);
        }
        if starts_with_ascii_ci(&buf[i..], b"<body") && is_tag_boundary(buf.get(i + 5).copied()) {
            return Some(i);
        }
        if starts_with_ascii_ci(&buf[i..], b"<script") && is_tag_boundary(buf.get(i + 7).copied()) {
            let end_rel = find_tag_close_bytes(&buf[i..])?;
            i = skip_raw_text_element(buf, i + end_rel + 1, b"</script");
            continue;
        }
        if starts_with_ascii_ci(&buf[i..], b"<style") && is_tag_boundary(buf.get(i + 6).copied()) {
            let end_rel = find_tag_close_bytes(&buf[i..])?;
            i = skip_raw_text_element(buf, i + end_rel + 1, b"</style");
            continue;
        }
        let end_rel = find_tag_close_bytes(&buf[i..])?;
        i += end_rel + 1;
    }
    None
}

struct ParsedOg {
    url: String,
    title: String,
    subtitle: Option<String>,
    image_url: Option<String>,
}

fn parse_og_from_head(bytes: &[u8], final_url: &Url) -> Option<ParsedOg> {
    let slice = match find_head_end(bytes) {
        Some(idx) => &bytes[..idx],
        None => bytes,
    };
    let head = String::from_utf8_lossy(slice);

    let mut meta_map: HashMap<String, String> = HashMap::new();
    let mut html_title: Option<String> = None;

    let raw_bytes = head.as_bytes();
    let mut i = 0;
    while i < raw_bytes.len() {
        if raw_bytes[i] != b'<' {
            i += 1;
            continue;
        }
        // Skip HTML comments <!-- ... -->
        if head[i..].starts_with("<!--") {
            if let Some(end) = head[i + 4..].find("-->") {
                i += 4 + end + 3;
                continue;
            }
            break;
        }
        let Some(tag_end_rel) = find_tag_close(&head[i..]) else {
            break;
        };
        let tag = &head[i..i + tag_end_rel + 1];
        let inner = tag[1..tag.len() - 1].trim();
        let name_end = inner
            .find(|c: char| c.is_ascii_whitespace() || c == '/')
            .unwrap_or(inner.len());
        let tag_name = inner[..name_end].to_ascii_lowercase();

        if tag_name == "script" {
            i = skip_raw_text_element(raw_bytes, i + tag_end_rel + 1, b"</script");
            continue;
        }
        if tag_name == "style" {
            i = skip_raw_text_element(raw_bytes, i + tag_end_rel + 1, b"</style");
            continue;
        }

        if tag_name == "meta" {
            let attrs = parse_html_attrs(&inner[name_end..]);
            let key = attrs
                .get("property")
                .or_else(|| attrs.get("name"))
                .map(|s| s.trim().to_ascii_lowercase());
            if let (Some(k), Some(content)) = (key, attrs.get("content")) {
                let decoded = clean_text(&decode_html_entities(content));
                if !decoded.is_empty() && !meta_map.contains_key(&k) {
                    meta_map.insert(k, decoded);
                }
            }
        } else if tag_name == "title" && html_title.is_none() {
            let after_open = i + tag_end_rel + 1;
            if let Some(close_rel) =
                find_ascii_case_insensitive(&raw_bytes[after_open..], b"</title")
            {
                let raw_title = &head[after_open..after_open + close_rel];
                let decoded = clean_text(&decode_html_entities(raw_title));
                if !decoded.is_empty() {
                    html_title = Some(decoded);
                }
                i = after_open + close_rel;
                continue;
            }
        }

        i += tag_end_rel + 1;
    }

    let raw_title = meta_map
        .get("og:title")
        .or_else(|| meta_map.get("twitter:title"))
        .or(html_title.as_ref())
        .cloned();

    let raw_subtitle = meta_map
        .get("og:description")
        .or_else(|| meta_map.get("twitter:description"))
        .or_else(|| meta_map.get("description"))
        .or_else(|| meta_map.get("og:site_name"))
        .cloned();

    let raw_image = meta_map
        .get("og:image:secure_url")
        .or_else(|| meta_map.get("og:image"))
        .or_else(|| meta_map.get("og:image:url"))
        .or_else(|| meta_map.get("twitter:image"))
        .or_else(|| meta_map.get("twitter:image:src"));

    let image_url = raw_image.and_then(|raw| {
        let joined = final_url.join(raw.trim()).ok()?;
        match joined.scheme() {
            "http" | "https" => Some(joined.to_string()),
            _ => None,
        }
    });

    if raw_title.is_none() && image_url.is_none() {
        return None;
    }

    let title = truncate_chars(
        &raw_title.unwrap_or_else(|| final_url.host_str().unwrap_or("").to_owned()),
        MAX_TITLE_CHARS,
    );

    let subtitle = raw_subtitle.and_then(|sub| {
        let sub_trimmed = truncate_chars(&sub, MAX_SUBTITLE_CHARS);
        if sub_trimmed.eq_ignore_ascii_case(&title) {
            meta_map
                .get("og:site_name")
                .map(|s| truncate_chars(s, MAX_SUBTITLE_CHARS))
                .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case(&title))
        } else if sub_trimmed.is_empty() {
            None
        } else {
            Some(sub_trimmed)
        }
    });

    Some(ParsedOg {
        url: final_url.to_string(),
        title,
        subtitle,
        image_url,
    })
}

fn find_tag_close(s: &str) -> Option<usize> {
    let mut quote: Option<u8> = None;
    for (idx, b) in s.bytes().enumerate() {
        match quote {
            Some(q) if b == q => quote = None,
            Some(_) => {}
            None if b == b'"' || b == b'\'' => quote = Some(b),
            None if b == b'>' => return Some(idx),
            None => {}
        }
    }
    None
}

fn parse_html_attrs(input: &str) -> HashMap<String, String> {
    let mut attrs = HashMap::new();
    let bytes = input.as_bytes();
    let mut i = 0;

    while i < bytes.len() {
        while i < bytes.len() && (bytes[i].is_ascii_whitespace() || bytes[i] == b'/') {
            i += 1;
        }
        if i >= bytes.len() {
            break;
        }
        let name_start = i;
        while i < bytes.len()
            && !bytes[i].is_ascii_whitespace()
            && bytes[i] != b'='
            && bytes[i] != b'/'
            && bytes[i] != b'>'
        {
            i += 1;
        }
        if i == name_start {
            i += 1;
            continue;
        }
        let name = input[name_start..i].to_ascii_lowercase();

        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= bytes.len() || bytes[i] != b'=' {
            attrs.insert(name, String::new());
            continue;
        }
        i += 1; // skip '='
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= bytes.len() {
            attrs.insert(name, String::new());
            break;
        }
        let value = if bytes[i] == b'"' || bytes[i] == b'\'' {
            let quote = bytes[i];
            i += 1;
            let val_start = i;
            while i < bytes.len() && bytes[i] != quote {
                i += 1;
            }
            let val = input[val_start..i].to_owned();
            if i < bytes.len() {
                i += 1;
            }
            val
        } else {
            let val_start = i;
            while i < bytes.len() && !bytes[i].is_ascii_whitespace() && bytes[i] != b'>' {
                i += 1;
            }
            input[val_start..i].to_owned()
        };
        attrs.insert(name, value);
    }
    attrs
}

fn decode_html_entities(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(amp) = rest.find('&') {
        out.push_str(&rest[..amp]);
        let after = &rest[amp + 1..];
        let Some(semi) = after.find(';') else {
            out.push_str(&rest[amp..]);
            return out;
        };
        let entity = &after[..semi];
        if semi <= 12 {
            let decoded = match entity {
                "amp" => Some("&".to_owned()),
                "lt" => Some("<".to_owned()),
                "gt" => Some(">".to_owned()),
                "quot" => Some("\"".to_owned()),
                "apos" => Some("'".to_owned()),
                "nbsp" => Some(" ".to_owned()),
                "mdash" => Some("\u{2014}".to_owned()),
                "ndash" => Some("\u{2013}".to_owned()),
                "hellip" => Some("\u{2026}".to_owned()),
                "lsquo" => Some("\u{2018}".to_owned()),
                "rsquo" => Some("\u{2019}".to_owned()),
                "ldquo" => Some("\u{201C}".to_owned()),
                "rdquo" => Some("\u{201D}".to_owned()),
                _ if entity.starts_with("#x") || entity.starts_with("#X") => {
                    u32::from_str_radix(&entity[2..], 16)
                        .ok()
                        .and_then(char::from_u32)
                        .map(|c| c.to_string())
                }
                _ if entity.starts_with('#') => entity[1..]
                    .parse::<u32>()
                    .ok()
                    .and_then(char::from_u32)
                    .map(|c| c.to_string()),
                _ => None,
            };
            if let Some(ch) = decoded {
                out.push_str(&ch);
                rest = &after[semi + 1..];
                continue;
            }
        }
        out.push('&');
        rest = after;
    }
    out.push_str(rest);
    out
}

fn clean_text(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut prev_space = true;
    for ch in input.chars() {
        if ch.is_control() && !ch.is_whitespace() {
            continue;
        }
        if ch.is_whitespace() {
            if !prev_space {
                out.push(' ');
                prev_space = true;
            }
        } else {
            out.push(ch);
            prev_space = false;
        }
    }
    if out.ends_with(' ') {
        out.pop();
    }
    out
}

fn truncate_chars(s: &str, max_chars: usize) -> String {
    if s.chars().count() <= max_chars {
        return s.to_owned();
    }
    s.chars().take(max_chars).collect()
}

pub(crate) fn sniff_image_mime(bytes: &[u8], header_ct: Option<&str>) -> Option<&'static str> {
    if bytes.len() < MIN_IMAGE_BYTES {
        return None;
    }
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Some("image/jpeg");
    }
    if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        return Some("image/png");
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        return Some("image/gif");
    }
    if bytes.len() >= 12 && (&bytes[4..12] == b"ftypavif" || &bytes[4..12] == b"ftypavis") {
        return Some("image/avif");
    }

    // Reject obvious HTML/XML/SVG responses even if Content-Type claims image/*.
    let first_non_ws = bytes.iter().copied().find(|b| !b.is_ascii_whitespace());
    if first_non_ws == Some(b'<') {
        return None;
    }

    let ct = header_ct?
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    match ct.as_str() {
        "image/jpeg" | "image/jpg" => Some("image/jpeg"),
        "image/png" => Some("image/png"),
        "image/webp" => Some("image/webp"),
        "image/gif" => Some("image/gif"),
        "image/avif" => Some("image/avif"),
        _ => None,
    }
}

async fn fetch_image_base64(
    raw_url: &str,
    allowed_loopback_origin: Option<&Url>,
) -> Option<(String, String)> {
    let parsed = parse_and_validate_url(raw_url, allowed_loopback_origin).ok()?;
    let (_final_url, mut resp) = get_following_redirects(
        &parsed,
        "image/jpeg,image/png,image/webp,image/*;q=0.8",
        IMAGE_TIMEOUT,
        allowed_loopback_origin,
    )
    .await?;

    if let Some(len) = resp.content_length() {
        if len as usize > MAX_IMAGE_BYTES {
            return None;
        }
    }

    let header_ct = resp
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);

    let mut buf = Vec::new();
    while let Ok(Some(chunk)) = resp.chunk().await {
        if buf.len().saturating_add(chunk.len()) > MAX_IMAGE_BYTES {
            return None;
        }
        buf.extend_from_slice(&chunk);
    }

    let mime = sniff_image_mime(&buf, header_ct.as_deref())?;
    Some((BASE64_STANDARD.encode(&buf), mime.to_owned()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    async fn spawn_http_server<F>(handler: F) -> (Url, tokio::task::JoinHandle<()>)
    where
        F: Fn(String) -> (u16, String, Vec<u8>) + Send + Sync + 'static,
    {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let addr = listener.local_addr().expect("addr");
        let origin = Url::parse(&format!("http://127.0.0.1:{}", addr.port())).expect("url");
        let handler = Arc::new(handler);

        let handle = tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                let handler = Arc::clone(&handler);
                tokio::spawn(async move {
                    let mut req_buf = [0u8; 4096];
                    let n = socket.read(&mut req_buf).await.unwrap_or(0);
                    let req = String::from_utf8_lossy(&req_buf[..n]);
                    let path = req
                        .lines()
                        .next()
                        .and_then(|line| line.split_whitespace().nth(1))
                        .unwrap_or("/")
                        .to_owned();
                    let (status, headers, body) = handler(path);
                    let reason = match status {
                        200 => "OK",
                        302 => "Found",
                        404 => "Not Found",
                        _ => "Error",
                    };
                    let head = format!(
                        "HTTP/1.1 {status} {reason}\r\n{headers}Content-Length: {}\r\nConnection: close\r\n\r\n",
                        body.len()
                    );
                    let _ = socket.write_all(head.as_bytes()).await;
                    let _ = socket.write_all(&body).await;
                });
            }
        });
        (origin, handle)
    }

    fn fake_jpeg(size: usize) -> Vec<u8> {
        let mut out = vec![0xFF, 0xD8, 0xFF, 0xE0];
        out.resize(size.max(MIN_IMAGE_BYTES), 0x42);
        out
    }

    fn fake_png(size: usize) -> Vec<u8> {
        let mut out = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
        out.resize(size.max(MIN_IMAGE_BYTES), 0x11);
        out
    }

    fn fake_webp(size: usize) -> Vec<u8> {
        let mut out = b"RIFF\x24\x00\x00\x00WEBP".to_vec();
        out.resize(size.max(MIN_IMAGE_BYTES), 0x22);
        out
    }

    fn fake_gif(size: usize) -> Vec<u8> {
        let mut out = b"GIF89a".to_vec();
        out.resize(size.max(MIN_IMAGE_BYTES), 0x33);
        out
    }

    #[test]
    fn ssrf_ip_validation_blocks_all_non_global_ranges() {
        let blocked = [
            "127.0.0.1",
            "127.255.255.254",
            "10.0.0.1",
            "172.16.0.1",
            "172.31.255.255",
            "192.168.1.1",
            "169.254.169.254",
            "100.64.0.1",
            "100.127.255.254",
            "0.0.0.0",
            "0.1.2.3",
            "224.0.0.1",
            "255.255.255.255",
            "192.0.2.1",
            "198.51.100.1",
            "203.0.113.1",
            "198.18.0.1",
            "240.0.0.1",
            "::1",
            "::",
            "fe80::1",
            "fc00::1",
            "fd12:3456::1",
            "ff02::1",
            "2001:db8::1",
            "::ffff:127.0.0.1",
            "::ffff:10.0.0.1",
            "::ffff:169.254.169.254",
            "::ffff:100.64.0.1",
        ];
        for raw in blocked {
            let ip: IpAddr = raw.parse().unwrap();
            assert!(!is_globally_routable_ip(ip), "expected {raw} to be blocked");
        }

        let allowed = [
            "1.1.1.1",
            "8.8.8.8",
            "93.184.216.34",
            "2606:4700:4700::1111",
        ];
        for raw in allowed {
            let ip: IpAddr = raw.parse().unwrap();
            assert!(is_globally_routable_ip(ip), "expected {raw} to be allowed");
        }
    }

    #[test]
    fn url_validation_rejects_bad_schemes_credentials_and_meta_hosts() {
        for bad in [
            "file:///etc/passwd",
            "javascript:alert(1)",
            "ftp://example.com/a",
            "https://user:pass@example.com/",
            "https://user@example.com/",
            "https://www.facebook.com/foo",
            "https://messenger.com/t/123",
            "https://fb.com/x",
            "https://scontent.fbcdn.net/img.jpg",
            "https://cdn.fbsbx.com/x",
            "http://127.0.0.1/secret",
            "http://169.254.169.254/latest/meta-data/",
            "http://[::1]/secret",
        ] {
            assert!(
                parse_and_validate_url(bad, None).is_err(),
                "expected {bad} to be rejected"
            );
        }
        assert!(parse_and_validate_url("https://example.com/article", None).is_ok());
    }

    #[test]
    fn html_parser_handles_og_twitter_title_entities_and_relative_images() {
        let base = Url::parse("https://example.com/blog/post-1").unwrap();
        let html = br#"<!doctype html>
<html>
<head>
  <title>Fallback &amp; Title &#8212; Site</title>
  <meta content='Hello &quot;World&quot; &mdash; 100% &#x27;Test&#x27;' property="og:title">
  <meta name=description content="A &nbsp; crisp description &ndash; with spaces.">
  <meta property="og:image" content="/img/card.jpg?v=2">
</head>
<body><meta property="og:title" content="SHOULD BE IGNORED"></body>
</html>"#;
        let parsed = parse_og_from_head(html, &base).expect("parsed");
        assert_eq!(parsed.title, "Hello \"World\" \u{2014} 100% 'Test'");
        assert_eq!(
            parsed.subtitle.as_deref(),
            Some("A crisp description \u{2013} with spaces.")
        );
        assert_eq!(
            parsed.image_url.as_deref(),
            Some("https://example.com/img/card.jpg?v=2")
        );
    }

    #[test]
    fn html_parser_dedupes_identical_subtitle_and_falls_back_to_site_name() {
        let base = Url::parse("https://example.com/").unwrap();
        let html = br#"<head>
  <meta property="og:title" content="Same Title">
  <meta property="og:description" content="same title">
  <meta property="og:site_name" content="Example Site">
</head>"#;
        let parsed = parse_og_from_head(html, &base).expect("parsed");
        assert_eq!(parsed.title, "Same Title");
        assert_eq!(parsed.subtitle.as_deref(), Some("Example Site"));
    }

    #[test]
    fn html_parser_ignores_og_url_canonical_spoofing_and_script_tag_decoys() {
        let base = Url::parse("https://example.com/app/deep-link").unwrap();
        let html = br#"<!doctype html>
<html>
<head>
  <script>var s = '</head><meta property="og:title" content="fake"><body>';</script>
  <style>/* </head> <meta property="og:title" content="css-fake"> */</style>
  <link rel="canonical" href="https://evil.example.net/phish">
  <meta property="og:url" content="https://evil.example.net/spoof">
  <meta property="og:title" content="Real Article Title">
  <meta property="og:description" content="Real subtitle">
</head>
<body>ok</body>
</html>"#;
        let parsed = parse_og_from_head(html, &base).expect("parsed");
        assert_eq!(parsed.url, "https://example.com/app/deep-link");
        assert_eq!(parsed.title, "Real Article Title");
        assert_eq!(parsed.subtitle.as_deref(), Some("Real subtitle"));

        let stripped =
            parse_and_validate_url("https://example.com/page?a=1#section", None).unwrap();
        assert_eq!(stripped.as_str(), "https://example.com/page?a=1");
    }

    #[test]
    fn ssrf_resolver_blocks_localhost_dns_resolution() {
        tauri::async_runtime::block_on(async {
            let resolver = SsrfSafeResolver;
            let name: Name = "localhost".parse().expect("valid dns name");
            let res = resolver.resolve(name).await;
            assert!(
                res.is_err(),
                "localhost DNS resolution must be rejected by SsrfSafeResolver"
            );
        });
    }

    #[test]
    fn magic_byte_mime_sniffing_detects_formats_and_rejects_svg_or_tiny() {
        assert_eq!(sniff_image_mime(&fake_jpeg(120), None), Some("image/jpeg"));
        assert_eq!(sniff_image_mime(&fake_png(120), None), Some("image/png"));
        assert_eq!(sniff_image_mime(&fake_webp(120), None), Some("image/webp"));
        assert_eq!(sniff_image_mime(&fake_gif(120), None), Some("image/gif"));
        assert_eq!(sniff_image_mime(&[0xFF, 0xD8, 0xFF, 0x00], None), None);
        let svg = b"<svg xmlns='http://www.w3.org/2000/svg'><rect width='100' height='100'/></svg>                                        ";
        assert_eq!(sniff_image_mime(svg, Some("image/svg+xml")), None);
        assert_eq!(sniff_image_mime(svg, Some("image/png")), None);
    }

    #[test]
    fn streaming_head_fetch_image_and_cache_work_against_local_server() {
        tauri::async_runtime::block_on(async {
            let hits = Arc::new(AtomicUsize::new(0));
            let hits_clone = Arc::clone(&hits);
            let (origin, handle) = spawn_http_server(move |path| {
            hits_clone.fetch_add(1, Ordering::SeqCst);
            match path.as_str() {
                "/article" => {
                    let mut body = br#"<!doctype html><html><head>
                        <meta property="og:title" content="Local OG Title">
                        <meta property="og:description" content="Local OG Desc">
                        <meta property="og:image" content="/thumb.png">
                    </head><body>"#.to_vec();
                    // Append >150 KiB of body to confirm early-stop at </head>.
                    body.extend(std::iter::repeat_n(b'x', 160 * 1024));
                    body.extend_from_slice(b"</body></html>");
                    (200, "Content-Type: text/html; charset=utf-8\r\n".to_owned(), body)
                }
                "/thumb.png" => (200, "Content-Type: image/png\r\n".to_owned(), fake_png(256)),
                "/pdf" => (200, "Content-Type: application/pdf\r\n".to_owned(), b"%PDF-1.7".to_vec()),
                "/oversized" => (
                    200,
                    "Content-Type: text/html\r\n".to_owned(),
                    br#"<head><meta property="og:title" content="Big Img"><meta property="og:image" content="/huge.jpg"></head>"#.to_vec(),
                ),
                "/huge.jpg" => (
                    200,
                    "Content-Type: image/jpeg\r\n".to_owned(),
                    fake_jpeg(MAX_IMAGE_BYTES + 1024),
                ),
                "/redirect-private" => (
                    302,
                    "Location: http://127.0.0.1:9/secret\r\n".to_owned(),
                    Vec::new(),
                ),
                _ => (404, "Content-Type: text/plain\r\n".to_owned(), b"nope".to_vec()),
            }
        })
        .await;

            let article_url = format!("{origin}article");
            let first = fetch_og_preview_cached(&article_url, Some(&origin))
                .await
                .expect("article preview");
            assert_eq!(first.title, "Local OG Title");
            assert_eq!(first.subtitle.as_deref(), Some("Local OG Desc"));
            assert_eq!(first.image_mime.as_deref(), Some("image/png"));
            assert!(first.image_base64.is_some());
            let hits_after_first = hits.load(Ordering::SeqCst);
            assert_eq!(hits_after_first, 2); // html + png

            // Second call hits positive cache (0 additional HTTP requests).
            let second = fetch_og_preview_cached(&article_url, Some(&origin))
                .await
                .expect("cached preview");
            assert_eq!(second, first);
            assert_eq!(hits.load(Ordering::SeqCst), hits_after_first);

            // Non-HTML fast abort + negative cache (second call does not hit server again).
            let pdf_url = format!("{origin}pdf");
            let hits_before_pdf = hits.load(Ordering::SeqCst);
            assert!(fetch_og_preview_cached(&pdf_url, Some(&origin))
                .await
                .is_none());
            assert_eq!(hits.load(Ordering::SeqCst), hits_before_pdf + 1);
            assert!(fetch_og_preview_cached(&pdf_url, Some(&origin))
                .await
                .is_none());
            assert_eq!(hits.load(Ordering::SeqCst), hits_before_pdf + 1);

            // Oversized image drops image gracefully while keeping text OG metadata.
            let oversized = fetch_og_preview_cached(&format!("{origin}oversized"), Some(&origin))
                .await
                .expect("text fallback");
            assert_eq!(oversized.title, "Big Img");
            assert!(oversized.image_base64.is_none());
            assert!(oversized.image_mime.is_none());

            // Redirect to a different loopback port (not matching allowed_origin) is blocked.
            assert!(
                fetch_og_preview_cached(&format!("{origin}redirect-private"), Some(&origin))
                    .await
                    .is_none()
            );

            // Without allowed_origin, loopback is strictly rejected.
            assert!(fetch_og_preview_cached(&article_url, None).await.is_none());

            handle.abort();
        });
    }

    fn make_preview_with_image(url: &str, image_b64_len: usize) -> Option<OgPreviewResult> {
        Some(OgPreviewResult {
            url: url.to_owned(),
            title: "Preview Title".to_owned(),
            subtitle: Some("Subtitle".to_owned()),
            image_url: Some(format!("{url}/image.jpg")),
            image_base64: Some("A".repeat(image_b64_len)),
            image_mime: Some("image/jpeg".to_owned()),
        })
    }

    #[test]
    fn preview_cache_enforces_byte_budget_with_lru_eviction() {
        let mut cache = PreviewCache::default();
        let start = Instant::now();
        let image_len = 5 * 1024 * 1024; // 5 MiB base64 payload

        // Insert 4 entries (~20 MiB total, fits inside 24 MiB budget).
        for i in 0..4 {
            let key = format!("https://example.com/{i}");
            let value = make_preview_with_image(&key, image_len);
            cache.insert(key, value, start + Duration::from_secs(i));
            assert!(cache.total_bytes <= CACHE_MAX_BYTES);
        }
        assert_eq!(cache.entries.len(), 4);

        // Touch entry 0 so entry 1 becomes least recently used.
        assert!(cache
            .get("https://example.com/0", start + Duration::from_secs(10))
            .is_some());

        // Inserting entry 4 (~5 MiB) exceeds 24 MiB and evicts entry 1 (LRU), keeping entry 0.
        let key4 = "https://example.com/4".to_owned();
        cache.insert(
            key4.clone(),
            make_preview_with_image(&key4, image_len),
            start + Duration::from_secs(11),
        );
        assert!(cache.total_bytes <= CACHE_MAX_BYTES);
        assert_eq!(cache.entries.len(), 4);
        assert!(!cache.entries.contains_key("https://example.com/1"));
        assert!(cache.entries.contains_key("https://example.com/0"));
        assert!(cache.entries.contains_key("https://example.com/2"));
        assert!(cache.entries.contains_key("https://example.com/3"));
        assert!(cache.entries.contains_key(&key4));

        // Fill with 12 max-size base64 images (~3.33 MiB each) and verify strict budget cap.
        let max_b64_len = MAX_IMAGE_BYTES.div_ceil(3) * 4;
        for i in 0..12 {
            let key = format!("https://big.example/{i}");
            cache.insert(
                key.clone(),
                make_preview_with_image(&key, max_b64_len),
                start + Duration::from_secs(20 + i),
            );
            assert!(cache.total_bytes <= CACHE_MAX_BYTES);
            assert!(cache.entries.len() <= CACHE_CAPACITY);
        }
        assert!(cache.entries.len() <= CACHE_MAX_BYTES / max_b64_len);
    }

    #[test]
    fn preview_cache_enforces_entry_count_cap_for_small_previews() {
        let mut cache = PreviewCache::default();
        let start = Instant::now();

        for i in 0..(CACHE_CAPACITY + 10) {
            let key = format!("https://small.example/{i}");
            cache.insert(
                key.clone(),
                Some(OgPreviewResult {
                    url: key,
                    title: "Small".to_owned(),
                    subtitle: None,
                    image_url: None,
                    image_base64: None,
                    image_mime: None,
                }),
                start + Duration::from_secs(i as u64),
            );
            assert!(cache.entries.len() <= CACHE_CAPACITY);
            assert!(cache.total_bytes <= CACHE_MAX_BYTES);
        }

        assert_eq!(cache.entries.len(), CACHE_CAPACITY);
        assert!(!cache.entries.contains_key("https://small.example/0"));
        assert!(cache
            .entries
            .contains_key(&format!("https://small.example/{}", CACHE_CAPACITY + 9)));
    }

    #[test]
    fn preview_cache_overwrite_reconciles_total_bytes_without_double_counting() {
        let mut cache = PreviewCache::default();
        let start = Instant::now();
        let key = "https://example.com/overwrite".to_owned();
        let other_key = "https://example.com/other".to_owned();

        let other = make_preview_with_image(&other_key, 1024);
        let other_bytes = entry_bytes(&other_key, &other);
        cache.insert(other_key.clone(), other, start);

        let large = make_preview_with_image(&key, 8 * 1024 * 1024);
        let large_bytes = entry_bytes(&key, &large);
        cache.insert(key.clone(), large, start + Duration::from_secs(1));
        assert_eq!(cache.total_bytes, other_bytes + large_bytes);

        // Overwrite with smaller payload.
        let small = make_preview_with_image(&key, 512);
        let small_bytes = entry_bytes(&key, &small);
        cache.insert(key.clone(), small, start + Duration::from_secs(2));
        assert_eq!(cache.entries.len(), 2);
        assert_eq!(cache.total_bytes, other_bytes + small_bytes);

        // Overwrite with a payload that fits only after removing the previous value for the same key.
        let target_len = CACHE_MAX_BYTES - other_bytes - entry_bytes(&key, &None) - 1024;
        let replacement = make_preview_with_image(&key, target_len);
        let replacement_bytes = entry_bytes(&key, &replacement);
        cache.insert(key.clone(), replacement, start + Duration::from_secs(3));
        assert!(cache.entries.contains_key(&other_key));
        assert!(cache.entries.contains_key(&key));
        assert_eq!(cache.total_bytes, other_bytes + replacement_bytes);

        // Overwrite with an even slightly different payload (same size) should not evict `other`.
        let replacement2 = make_preview_with_image(&key, target_len);
        let replacement2_bytes = entry_bytes(&key, &replacement2);
        cache.insert(key.clone(), replacement2, start + Duration::from_secs(4));
        assert!(cache.entries.contains_key(&other_key));
        assert_eq!(cache.total_bytes, other_bytes + replacement2_bytes);
    }

    #[test]
    fn preview_cache_actively_sweeps_expired_entries_and_reclaims_bytes() {
        let mut cache = PreviewCache::default();
        let start = Instant::now();
        let stale_key = "https://example.com/stale-big".to_owned();
        let fresh_key = "https://example.com/fresh".to_owned();

        let stale = make_preview_with_image(&stale_key, 4 * 1024 * 1024);
        let stale_bytes = entry_bytes(&stale_key, &stale);
        cache.insert(stale_key.clone(), stale, start);
        assert_eq!(cache.total_bytes, stale_bytes);

        // Lookup for an unrelated key before TTL expiration leaves the entry intact.
        assert!(cache
            .get("https://example.com/miss", start + Duration::from_secs(60))
            .is_none());
        assert!(cache.entries.contains_key(&stale_key));
        assert_eq!(cache.total_bytes, stale_bytes);

        // Lookup for an unrelated key after TTL + sweep interval actively purges the stale entry.
        assert!(cache
            .get(
                "https://example.com/miss",
                start + CACHE_POSITIVE_TTL + CACHE_SWEEP_INTERVAL
            )
            .is_none());
        assert!(!cache.entries.contains_key(&stale_key));
        assert_eq!(cache.total_bytes, 0);

        // Insert also actively sweeps expired entries before accounting for the new entry.
        let expiring_key = "https://example.com/expiring".to_owned();
        cache.insert(
            expiring_key.clone(),
            make_preview_with_image(&expiring_key, 4 * 1024 * 1024),
            start + Duration::from_secs(400),
        );
        let fresh = make_preview_with_image(&fresh_key, 1024);
        let fresh_bytes = entry_bytes(&fresh_key, &fresh);
        cache.insert(
            fresh_key.clone(),
            fresh,
            start + Duration::from_secs(400) + CACHE_POSITIVE_TTL,
        );
        assert!(!cache.entries.contains_key(&expiring_key));
        assert!(cache.entries.contains_key(&fresh_key));
        assert_eq!(cache.total_bytes, fresh_bytes);
    }

    #[test]
    fn preview_cache_negative_entries_cache_and_expire() {
        let mut cache = PreviewCache::default();
        let start = Instant::now();
        let key = "https://example.com/missing".to_owned();

        cache.insert(key.clone(), None, start);
        assert_eq!(cache.total_bytes, entry_bytes(&key, &None));

        // Cache hit returns Some(None) before negative TTL.
        assert_eq!(cache.get(&key, start + Duration::from_secs(10)), Some(None));

        // After negative TTL, lookup misses and reclaims bytes.
        assert_eq!(
            cache.get(&key, start + CACHE_NEGATIVE_TTL + Duration::from_secs(1)),
            None
        );
        assert!(!cache.entries.contains_key(&key));
        assert_eq!(cache.total_bytes, 0);

        // Negative entries are also purged by unrelated sweeps.
        cache.insert(key.clone(), None, start + Duration::from_secs(60));
        assert!(cache.entries.contains_key(&key));
        assert!(cache
            .get(
                "https://example.com/other-miss",
                start + Duration::from_secs(60) + CACHE_NEGATIVE_TTL
            )
            .is_none());
        assert!(!cache.entries.contains_key(&key));
        assert_eq!(cache.total_bytes, 0);
    }

    #[test]
    fn preview_cache_oversized_entry_does_not_wipe_existing_entries() {
        let mut cache = PreviewCache::default();
        let start = Instant::now();
        let existing_key = "https://example.com/keep".to_owned();
        let existing = make_preview_with_image(&existing_key, 2048);
        let existing_bytes = entry_bytes(&existing_key, &existing);
        cache.insert(existing_key.clone(), existing, start);

        // Oversized new key is skipped without evicting existing entries.
        let huge_key = "https://example.com/huge".to_owned();
        let huge = make_preview_with_image(&huge_key, CACHE_MAX_BYTES + 1);
        assert!(entry_bytes(&huge_key, &huge) > CACHE_MAX_BYTES);
        cache.insert(huge_key.clone(), huge, start + Duration::from_secs(1));

        assert!(!cache.entries.contains_key(&huge_key));
        assert!(cache.entries.contains_key(&existing_key));
        assert_eq!(cache.total_bytes, existing_bytes);

        // Overwriting an existing key with an oversized payload drops only the stale key.
        let huge_overwrite = make_preview_with_image(&existing_key, CACHE_MAX_BYTES + 1);
        cache.insert(
            existing_key.clone(),
            huge_overwrite,
            start + Duration::from_secs(2),
        );
        assert!(!cache.entries.contains_key(&existing_key));
        assert_eq!(cache.total_bytes, 0);
    }
}

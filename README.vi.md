<p align="center">
  <img src="branding/icon-1024.svg" width="96" alt="Messa">
</p>

<h1 align="center">Messa</h1>

<p align="center">
  Ứng dụng Messenger gọn nhẹ, mượt mà cho Windows kèm thêm vài tiện ích hay.<br>
  <a href="README.md">English</a>
</p>

Messa mở `https://www.facebook.com/messages/` trong một cửa sổ Windows WebView2 riêng biệt xây dựng bằng Tauri v2, phát triển từ [toanbku/fmess](https://github.com/toanbku/fmess) theo giấy phép MIT.

## Tính năng

- **Giao diện tập trung.** Mở thẳng Messenger mà không có News Feed, Reels hay thanh điều hướng của Facebook.
- **Đoạn chat đã ghim.** Hiển thị các đoạn chat đã ghim đồng bộ từ điện thoại và đoạn chat ghim cục bộ theo tài khoản ngay đầu danh sách.
- **Quyền riêng tư.** Bật/tắt Ẩn trạng thái đang nhập, Ẩn ảnh đại diện và Chế độ che thông tin nhạy cảm ngay trong Cài đặt.
- **Theme và phông chữ.** Có sẵn theme Zalo, WhatsApp và Teams (kèm biểu tượng ứng dụng có huy hiệu Messa), hỗ trợ tự thêm theme `.css` (tương thích cả header `/* Messa theme` lẫn `/* fMess theme`) và phông chữ `.ttf`/`.otf` trên máy.
- **Cài đặt Messenger tập trung.** Đồng bộ âm thanh thông báo, Không làm phiền, Chế độ tối và Trạng thái hoạt động ngay cạnh cài đặt của Messa.
- **Tối ưu bàn phím & chạy nền.** Huy hiệu số tin chưa đọc trên taskbar, đóng cửa sổ thu gọn xuống khay hệ thống và bộ phím tắt điều hướng nhanh.
- **Gọn nhẹ.** Dùng WebView2 có sẵn trên Windows thay vì đóng gói kèm Chromium.

## Phím tắt

Nhấn `Ctrl+/` bất cứ lúc nào trong Messa để xem toàn bộ phím tắt hoặc bấm vào một phím tắt để đổi phím. Giữ phím `Ctrl` trong chốc lát để hiện số `1`–`9` bên cạnh các đoạn chat đầu danh sách.

| Phím tắt | Chức năng |
|---|---|
| `Ctrl+/` | Xem danh sách phím tắt |
| `Ctrl+L` | Chuyển nhanh vào ô nhập tin |
| `Ctrl+K` | Tìm kiếm đoạn chat |
| `Ctrl+F` | Tìm trong đoạn chat hiện tại |
| `Ctrl+N` | Tin nhắn mới |
| `Ctrl+1` … `Ctrl+9` | Mở đoạn chat thứ 1 … 9 |
| `Ctrl+Tab` / `Ctrl+Shift+Tab` | Chuyển nhanh đoạn chat gần đây |
| `Alt+Down` / `Alt+Up` | Đoạn chat kế tiếp / trước đó trong danh sách |
| `Alt+Shift+Down` / `Alt+Shift+Up` | Đoạn chat chưa đọc kế tiếp / trước đó |
| `Ctrl+Shift+H` | Về danh sách chat |
| `Ctrl+Shift+E` | Thu gọn danh sách chat |
| `Ctrl+Alt+B` | Mở hoặc đóng thông tin đoạn chat |
| `Ctrl+Alt+M` | Tắt thông báo đoạn chat này |
| `Ctrl+Alt+V` / `A` / `S` / `G` / `E` | Ghi âm / đính kèm tệp / nhãn dán / GIF / biểu cảm |
| `Ctrl+B` / `Ctrl+I` / `Ctrl+Shift+S` | In đậm / in nghiêng / gạch ngang trong ô nhập tin |
| ``Ctrl+` `` / ``Ctrl+Shift+` `` / `Ctrl+Shift+.` | Chữ dạng mã / khối mã / trích dẫn trong ô nhập tin |
| `Ctrl+Shift+A` | Mở menu tài khoản |
| `Ctrl+Shift+X` | Bật hoặc tắt chế độ che nội dung |
| `Ctrl+Shift+M` | Bật hoặc tắt âm thanh thông báo |
| `Ctrl++` / `Ctrl+-` / `Ctrl+0` | Phóng to / thu nhỏ / cỡ mặc định (hoặc thu phóng ảnh đang xem) |
| `Ctrl+,` | Cài đặt |

## Quyền riêng tư

Messa hiển thị `facebook.com/messages` trực tiếp bằng WebView2 của hệ điều hành. Bạn đăng nhập trực tiếp trên trang của Facebook; Messa không thấy mật khẩu, không có máy chủ riêng và không gửi dữ liệu phân tích. Trang web chỉ gọi được danh sách lệnh Tauri giới hạn trong `src-tauri/capabilities/messenger-web.json`.

## Build từ mã nguồn

Cần Windows 10/11, Rust (stable), Node.js, pnpm và các [yêu cầu của Tauri v2](https://v2.tauri.app/start/prerequisites/).

```sh
pnpm install
pnpm tauri dev
```

Chạy bộ kiểm thử tự động:

```sh
node tests/run-all.mjs
```

### Linux (hỗ trợ không chính thức)

Windows vẫn là nền tảng chính thức, nhưng bạn có thể tự build Messa trên Linux bằng WebKitGTK. Cài sẵn các gói hệ thống sau trước khi build hoặc chạy bản thực thi trực tiếp:

- **Debian / Ubuntu:** `libwebkit2gtk-4.1-dev`, `gstreamer1.0-plugins-good` (cần cho phát âm thanh và video), `libayatana-appindicator3-dev` (hoặc `libappindicator3-dev`) và `librsvg2-dev`.
- **Arch / CachyOS:** `webkit2gtk-4.1`, `gst-plugins-good` (cần cho phát âm thanh và video), `libappindicator` (tên mới của `libappindicator-gtk3`) và `librsvg`.

## Tự làm theme

Theme là một file `.css` duy nhất, thêm vào ở **Cài đặt › Theme › Thêm…**. Bắt đầu từ [`themes/starter/starter.css`](themes/starter/starter.css) hoặc xem hướng dẫn tại [`themes/README.md`](themes/README.md).

## Cách hoạt động

Cửa sổ chính tải trực tiếp `facebook.com/messages`. Lúc build, `src-tauri/build.rs` chạy `scripts/build-inject.mjs` (`esbuild`) để đóng gói các module TypeScript trong `src-tauri/src/inject/` thành một script duy nhất chèn trước khi trang tải. Script này tuỳ biến giao diện qua các biến CSS của Facebook, bổ sung phím tắt, đoạn chat đã ghim và đồng bộ cài đặt, đồng thời chuyển thông báo và huy hiệu sang hệ điều hành. Các tên hook nội bộ cũ (`window.__fmess*`, `data-fmess-*`, `--fmess-*`) vẫn được giữ nguyên để tương thích với các theme và script hiện có.

## Ghi công

Phát triển từ [fMess](https://github.com/toanbku/fmess) của [Toan Ho](https://github.com/toanbku).

Messa không liên kết với, không được bảo trợ hay tài trợ bởi Meta Platforms, Inc. Messenger và Facebook là nhãn hiệu của Meta Platforms, Inc.

## Giấy phép

[MIT](LICENSE)

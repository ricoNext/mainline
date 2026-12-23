//! 预览截图：把当前 WebView 画面截成 PNG data URL。
//!
//! 前端拿到整窗截图后按预览 iframe 的可见区域裁剪，作为附件放进对话输入框。
//! macOS 使用 `WKWebView.takeSnapshotWithConfiguration:completionHandler:`，
//! 直接抓取 WebView 已渲染的真实像素（包括跨源 iframe），不需要屏幕录制权限。

/// 截取主窗口 WebView 的当前画面，返回 `data:image/png;base64,...`。
#[tauri::command]
pub async fn capture_webview(app: tauri::AppHandle) -> Result<String, String> {
    #[cfg(target_os = "macos")]
    {
        capture_webview_macos(app).await
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        Err("当前平台暂不支持预览截图".to_string())
    }
}

#[cfg(target_os = "macos")]
async fn capture_webview_macos(app: tauri::AppHandle) -> Result<String, String> {
    use std::sync::Mutex;

    use block2::RcBlock;
    use objc2::MainThreadMarker;
    use objc2_app_kit::NSImage;
    use objc2_foundation::NSError;
    use objc2_web_kit::{WKSnapshotConfiguration, WKWebView};
    use tauri::Manager;

    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "找不到主窗口".to_string())?;
    let (tx, rx) = tokio::sync::oneshot::channel::<Result<String, String>>();
    let tx = Mutex::new(Some(tx));

    window
        .with_webview(move |platform| {
            let Some(mtm) = MainThreadMarker::new() else {
                if let Some(tx) = tx.lock().ok().and_then(|mut slot| slot.take()) {
                    let _ = tx.send(Err("截图必须主线程调用".to_string()));
                }
                return;
            };
            let view: &WKWebView = unsafe { &*platform.inner().cast::<WKWebView>() };
            let config = unsafe { WKSnapshotConfiguration::new(mtm) };
            let block = RcBlock::new(move |image: *mut NSImage, error: *mut NSError| {
                let outcome = unsafe { snapshot_to_png_data_url(image, error) };
                if let Some(tx) = tx.lock().ok().and_then(|mut slot| slot.take()) {
                    let _ = tx.send(outcome);
                }
            });
            unsafe {
                view.takeSnapshotWithConfiguration_completionHandler(Some(&config), &block);
            }
        })
        .map_err(|err| format!("无法调用截图接口：{err}"))?;

    match tokio::time::timeout(std::time::Duration::from_secs(10), rx).await {
        Ok(Ok(result)) => result,
        Ok(Err(_)) => Err("截图回调已中断".to_string()),
        Err(_) => Err("截图超时，请重试".to_string()),
    }
}

/// 把 `WKWebView` 返回的 NSImage 转成 PNG data URL。
///
/// # Safety
/// `image` / `error` 必须是指向有效 Objective-C 对象或空的指针。
#[cfg(target_os = "macos")]
unsafe fn snapshot_to_png_data_url(
    image: *mut objc2_app_kit::NSImage,
    error: *mut objc2_foundation::NSError,
) -> Result<String, String> {
    use base64::Engine;
    use objc2::AnyThread;
    use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep, NSBitmapImageRepPropertyKey};
    use objc2_foundation::NSDictionary;

    if image.is_null() {
        let message = if error.is_null() {
            "未知错误".to_string()
        } else {
            unsafe { (*error).localizedDescription().to_string() }
        };
        return Err(format!("截图失败：{message}"));
    }
    let image = unsafe { &*image };
    let tiff = image
        .TIFFRepresentation()
        .ok_or_else(|| "截图编码失败".to_string())?;
    let rep = NSBitmapImageRep::initWithData(NSBitmapImageRep::alloc(), &tiff)
        .ok_or_else(|| "截图解码失败".to_string())?;
    let props = NSDictionary::<NSBitmapImageRepPropertyKey, objc2::runtime::AnyObject>::new();
    let png = unsafe { rep.representationUsingType_properties(NSBitmapImageFileType::PNG, &props) }
        .ok_or_else(|| "生成 PNG 失败".to_string())?;
    let encoded = base64::engine::general_purpose::STANDARD.encode(png.to_vec());
    Ok(format!("data:image/png;base64,{encoded}"))
}

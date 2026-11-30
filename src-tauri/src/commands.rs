//! Rust 侧只做四件事：存档读写、纯文本镜像、导出文件、公开网页剪藏。
//! 所有笔记内容以 JSON 存档为单一事实源，同时镜像成 notes/*.md / *.html，
//! 让「数据自己掌握」不是口号：磁盘上随时有一堆能用记事本打开的普通文件。

use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::Value;
use std::collections::HashSet;
use std::fs;
use std::io::{self, ErrorKind, Write};
use std::net::{IpAddr, SocketAddr, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::sync::{OnceLock, RwLock};

/// 当前数据目录，运行时可切换。自定义目录写在固定位置的 zhijian.conf 里，
/// 所以配置永远找得到，不会跟着数据目录一起搬走。
pub static DATA_DIR: RwLock<Option<PathBuf>> = RwLock::new(None);
pub static CONFIG_PATH: OnceLock<PathBuf> = OnceLock::new();
/// 关闭主窗口的行为："hide"（最小化到托盘，默认）或 "exit"（直接退出）。
/// 持久化在 behavior.conf（与 zhijian.conf 同目录），前端改设置时同步过来。
pub static CLOSE_MODE: RwLock<String> = RwLock::new(String::new());
/// 托盘退出握手：main 在退出前发事件让前端落盘，前端保存完调用本命令确认。
/// 只保存第一个发送端，重复点击「退出」不会覆盖正在等待的那一次握手。
pub static SAVE_ACK: OnceLock<std::sync::mpsc::Sender<()>> = OnceLock::new();

/// 前端已把 wsRef.current 写盘完成，可以放心退出。
#[tauri::command]
pub fn save_ack() {
    if let Some(tx) = SAVE_ACK.get() {
        let _ = tx.send(());
    }
}

/// behavior.conf 与 zhijian.conf 放在同一目录（默认数据目录），不跟数据目录走。
pub fn behavior_path() -> Option<PathBuf> {
    conf_path().and_then(|p| p.parent().map(|d| d.join("behavior.conf")))
}

/// 读取持久化的关闭行为，setup 阶段调用；缺省 "hide"（最小化到托盘）。
pub fn load_close_mode() -> String {
    behavior_path()
        .and_then(|p| fs::read_to_string(p).ok())
        .map(|s| s.trim().to_string())
        .filter(|s| s == "hide" || s == "exit")
        .unwrap_or_else(|| "hide".to_string())
}

#[tauri::command]
pub fn set_close_behavior(mode: String) -> Result<(), String> {
    if mode != "hide" && mode != "exit" {
        return Err("未知的关闭行为".into());
    }
    *CLOSE_MODE.write().map_err(|e| format!("关闭行为锁异常：{e}"))? = mode.clone();
    if let Some(p) = behavior_path() {
        if let Err(e) = fs::write(&p, &mode) {
            eprintln!("[zhijian] behavior.conf 写入失败：{e}");
        }
    }
    Ok(())
}

fn dir() -> Result<PathBuf, String> {
    DATA_DIR
        .read()
        .map_err(|e| format!("数据目录锁异常：{e}"))?
        .clone()
        .ok_or_else(|| "数据目录尚未初始化".to_string())
}

fn conf_path() -> Option<&'static PathBuf> {
    CONFIG_PATH.get()
}

#[tauri::command]
pub fn data_dir() -> Result<String, String> {
    Ok(dir()?.to_string_lossy().to_string())
}

#[tauri::command]
pub fn default_data_dir() -> Result<String, String> {
    Ok(conf_path()
        .and_then(|p| p.parent())
        .unwrap_or_else(|| Path::new("."))
        .to_string_lossy()
        .to_string())
}

#[tauri::command]
pub async fn pick_data_dir() -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(|| -> Result<Option<String>, String> {
        Ok(rfd::FileDialog::new()
            .pick_folder()
            .map(|p| p.to_string_lossy().to_string()))
    })
    .await
    .map_err(|e| format!("选择目录失败：{e}"))?
}

/// 切换数据目录：校验可写 → 把现有存档与镜像复制过去（旧目录保留）→ 写配置 → 热切换。
#[tauri::command]
pub fn set_data_dir(path: String) -> Result<String, String> {
    let new_dir = PathBuf::from(path.trim());
    if new_dir.as_os_str().is_empty() {
        return Err("路径不能为空".into());
    }
    fs::create_dir_all(&new_dir).map_err(|e| format!("无法创建目录：{e}"))?;
    let probe = new_dir.join(".zhijian-write-test");
    fs::write(&probe, b"ok").map_err(|e| format!("目录不可写：{e}"))?;
    let _ = fs::remove_file(&probe);

    let old = dir()?;
    if old != new_dir {
        let old_ws = old.join("workspace.json");
        let new_ws = new_dir.join("workspace.json");
        if old_ws.exists() && !new_ws.exists() {
            fs::copy(&old_ws, &new_ws).map_err(|e| format!("复制存档失败：{e}"))?;
            let old_notes = old.join("notes");
            if old_notes.is_dir() {
                crate::copy_dir(&old_notes, &new_dir.join("notes"))
                    .map_err(|e| format!("复制笔记镜像失败：{e}"))?;
            }
        }
    }
    if let Some(cfg) = conf_path() {
        fs::write(cfg, new_dir.to_string_lossy().as_bytes())
            .map_err(|e| format!("写入配置失败：{e}"))?;
    }
    *DATA_DIR
        .write()
        .map_err(|e| format!("数据目录锁异常：{e}"))? = Some(new_dir.clone());
    Ok(new_dir.to_string_lossy().to_string())
}

#[tauri::command]
pub fn reset_data_dir() -> Result<String, String> {
    let cfg = conf_path().ok_or_else(|| "配置路径尚未初始化".to_string())?;
    let _ = fs::remove_file(cfg);
    let default = cfg.parent().unwrap_or_else(|| Path::new(".")).to_path_buf();
    *DATA_DIR
        .write()
        .map_err(|e| format!("数据目录锁异常：{e}"))? = Some(default.clone());
    Ok(default.to_string_lossy().to_string())
}

#[tauri::command]
pub fn load_workspace() -> Result<Option<String>, String> {
    let path = dir()?.join("workspace.json");
    if !path.exists() {
        return Ok(None);
    }
    let text = fs::read_to_string(&path).map_err(|e| format!("读取存档失败：{e}"))?;
    Ok(Some(text))
}

#[tauri::command]
pub fn save_workspace(json: String) -> Result<(), String> {
    let root = dir()?;
    fs::create_dir_all(&root).map_err(|e| format!("创建数据目录失败：{e}"))?;

    // 前端随存档带一份 Markdown 镜像（富文本笔记由 turndown 转好）。
    // 这个临时字段只用于写 notes/*.md，绝不能落进 workspace.json。
    let (clean_json, mirrors) = match serde_json::from_str::<Value>(&json) {
        Ok(mut v) => {
            let m = v.get("__markdownMirrors").cloned();
            if let Value::Object(ref mut map) = v {
                map.remove("__markdownMirrors");
            }
            (serde_json::to_string(&v).unwrap_or_else(|_| json.clone()), m)
        }
        Err(_) => (json.clone(), None),
    };

    // 原子写：先写 .tmp 再 rename，避免断电/崩溃时留下一半的 workspace.json。
    let tmp = root.join("workspace.json.tmp");
    {
        let mut f = fs::File::create(&tmp).map_err(|e| format!("创建临时文件失败：{e}"))?;
        f.write_all(clean_json.as_bytes())
            .map_err(|e| format!("写入存档失败：{e}"))?;
        f.sync_all().map_err(|e| format!("刷盘失败：{e}"))?;
    }
    fs::rename(&tmp, root.join("workspace.json"))
        .map_err(|e| format!("提交存档失败：{e}"))?;

    // 镜像失败不能反过来弄丢主存档，只把错误写日志。
    if let Err(e) = mirror_notes(&root, &clean_json, mirrors.as_ref()) {
        eprintln!("[zhijian] 镜像笔记失败：{e}");
    }
    Ok(())
}

fn safe_name(s: &str) -> String {
    let cleaned: String = s
        .chars()
        .map(|c| match c {
            '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '-',
            c if c.is_control() => '-',
            _ => c,
        })
        .collect();
    // Windows 会自动去掉文件名末尾的点与空格，两个不同标题可能因此指向同一个文件。
    let trimmed = cleaned.trim_matches(|c| c == '-' || c == ' ' || c == '.');
    let short: String = trimmed.chars().take(48).collect();
    let short = short.trim_end_matches(|c| c == ' ' || c == '.');
    if short.is_empty() {
        return "未命名笔记".to_string();
    }
    // CON / NUL / COM1 / LPT9 等设备名即使带扩展名也不能作为 Windows 文件名。
    let stem = short.split('.').next().unwrap_or(&short).to_ascii_uppercase();
    let reserved = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (stem.len() == 4
            && (stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.as_bytes()[3].is_ascii_digit()
            && stem.as_bytes()[3] != b'0');
    if reserved {
        format!("_{short}")
    } else {
        short.to_string()
    }
}

fn escape_html(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

/// 每篇非回收站笔记镜像成一个普通文本文件；标题改名或删除后清理旧文件。
fn mirror_notes(root: &Path, json: &str, mirrors: Option<&Value>) -> Result<(), String> {
    let value: Value = serde_json::from_str(json).map_err(|e| e.to_string())?;
    let notes = value
        .get("notes")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let notes_dir = root.join("notes");
    fs::create_dir_all(&notes_dir).map_err(|e| e.to_string())?;

    // 只清理「上次确实由应用生成、这次不再需要」的文件。
    // 早期版本会把 notes/ 下所有 .md/.html 一律删掉，用户自己放进这个目录
    // 的文件会被静默抹掉。清单不存在时按空处理：宁可留下孤儿文件也不误删。
    let index_path = notes_dir.join(".mirror-index.json");
    let previous: HashSet<String> = fs::read_to_string(&index_path)
        .ok()
        .and_then(|s| serde_json::from_str::<Vec<String>>(&s).ok())
        .map(|names| names.into_iter().collect())
        .unwrap_or_default();

    let mut keep: HashSet<String> = HashSet::new();
    for note in &notes {
        let id = note.get("id").and_then(|v| v.as_str()).unwrap_or("");
        if id.is_empty() {
            continue;
        }
        // 回收站里的笔记不镜像，恢复后会自动重新出现。
        if note.get("trashed").and_then(|v| v.as_bool()).unwrap_or(false) {
            continue;
        }
        let title = note.get("title").and_then(|v| v.as_str()).unwrap_or("未命名笔记");
        let mode = note.get("mode").and_then(|v| v.as_str()).unwrap_or("markdown");
        let content = note.get("content").and_then(|v| v.as_str()).unwrap_or("");
        // 正文里的附件短引用要还原成 data URL，否则 notes/*.md 单独打开时看不到图。
        let mut resolved = content.to_string();
        if let Some(arr) = note.get("attachments").and_then(|v| v.as_array()) {
            for a in arr {
                if let (Some(aid), Some(url)) = (
                    a.get("id").and_then(|v| v.as_str()),
                    a.get("dataUrl").and_then(|v| v.as_str()),
                ) {
                    resolved = resolved.replace(&format!("zhijian-attachment:{aid}"), url);
                }
            }
        }
        let tags = note
            .get("tags")
            .and_then(|v| v.as_array())
            .map(|arr| arr.iter().filter_map(|t| t.as_str()).collect::<Vec<_>>().join(", "))
            .unwrap_or_default();
        let source = note.get("sourceUrl").and_then(|v| v.as_str()).unwrap_or("");
        let tail: String = id.chars().rev().take(6).collect();

        let mut head = format!("# {title}\n\n");
        if !tags.is_empty() {
            head.push_str(&format!("> 标签：{tags}\n"));
        }
        if !source.is_empty() {
            head.push_str(&format!("> 来源：{source}\n"));
        }
        head.push('\n');

        // 路线 A：默认富文本后仍给每篇笔记一份可读的 .md 镜像。
        // HTML→Markdown 在前端用 turndown 做好随存档传来，Rust 不重复实现转换器。
        let mut files: Vec<(&str, String)> = Vec::new();
        if mode == "rich" {
            let meta = format!("标签：{tags}　来源：{source}");
            files.push((
                "html",
                format!(
                    "<!doctype html>\n<html lang=\"zh-CN\"><head><meta charset=\"utf-8\" />\n<title>{}</title></head><body>\n<h1>{}</h1>\n<p><small>{}</small></p>\n<hr />\n{}\n</body></html>\n",
                    escape_html(title), escape_html(title), escape_html(&meta), resolved
                ),
            ));
            if let Some(md) = mirrors.and_then(|m| m.get(id)).and_then(|v| v.as_str()) {
                files.push(("md", format!("{head}{md}\n")));
            }
        } else {
            files.push(("md", format!("{head}{resolved}\n")));
        }

        for (ext, body) in files {
            let filename = format!("{}-{}.{}", safe_name(title), tail, ext);
            keep.insert(filename.clone());
            let path = notes_dir.join(&filename);
            // 只在内容真的变了才写，标题栏每敲一个字不会反复碰磁盘。
            if fs::read_to_string(&path).ok().as_deref() != Some(body.as_str()) {
                fs::write(&path, body).map_err(|e| format!("写 {filename} 失败：{e}"))?;
            }
        }
    }

    for name in previous.difference(&keep) {
        let path = notes_dir.join(name);
        if path.is_file() {
            let _ = fs::remove_file(&path);
        }
    }

    // 更新清单：同样走 tmp + rename，避免中途崩溃留下半截 JSON 导致下次全量误判。
    let mut names: Vec<String> = keep.into_iter().collect();
    names.sort();
    let tmp = notes_dir.join(".mirror-index.json.tmp");
    fs::write(
        &tmp,
        serde_json::to_string(&names).map_err(|e| format!("序列化镜像清单失败：{e}"))?,
    )
    .map_err(|e| format!("写镜像清单失败：{e}"))?;
    fs::rename(&tmp, &index_path).map_err(|e| format!("提交镜像清单失败：{e}"))?;
    Ok(())
}

#[tauri::command]
pub async fn save_export(name: String, content: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<String, String> {
        let path = rfd::FileDialog::new()
            .set_file_name(&name)
            .save_file()
            .ok_or_else(|| "已取消保存".to_string())?;
        fs::write(&path, content).map_err(|e| format!("写入文件失败：{e}"))?;
        Ok(path.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| format!("导出任务失败：{e}"))?
}

#[tauri::command]
pub async fn save_export_binary(name: String, base64: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<String, String> {
        let bytes = STANDARD
            .decode(base64.as_bytes())
            .map_err(|e| format!("解码失败：{e}"))?;
        let path = rfd::FileDialog::new()
            .set_file_name(&name)
            .save_file()
            .ok_or_else(|| "已取消保存".to_string())?;
        fs::write(&path, bytes).map_err(|e| format!("写入文件失败：{e}"))?;
        Ok(path.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| format!("导出任务失败：{e}"))?
}

/// 判断一个 IP 是否属于可安全访问的公网地址。
/// 用标准库的语义判断代替手写字符串匹配，顺带挡住 100.64/10（CGNAT）、
/// 192.0.0.0/24、198.18/15、IPv6 ULA / 链路本地等容易漏掉的内网段。
fn is_public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            if v4.is_unspecified()
                || v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_multicast()
                || v4.is_broadcast()
                || v4.is_documentation()
            {
                return false;
            }
            let o = v4.octets();
            !(o[0] == 0
                || (o[0] == 100 && (64..=127).contains(&o[1]))
                || (o[0] == 192 && o[1] == 0 && o[2] == 0)
                || (o[0] == 198 && (o[1] == 18 || o[1] == 19))
                || o[0] >= 224)
        }
        IpAddr::V6(v6) => {
            if v6.is_unspecified() || v6.is_loopback() || v6.is_multicast() {
                return false;
            }
            // IPv4-mapped 地址按 v4 规则再判一次。
            if let Some(v4) = v6.to_ipv4() {
                return is_public_ip(IpAddr::V4(v4));
            }
            let s = v6.segments();
            // fc00::/7 唯一本地地址、fe80::/10 链路本地地址。
            (s[0] & 0xfe00) != 0xfc00 && (s[0] & 0xffc0) != 0xfe80
        }
    }
}

/// 只用于「剪藏公开网页」。挡掉本机 / 内网 / 云元数据地址，
/// 避免这个入口被当成本机端口扫描器用。
///
/// 注意：ureq 2 默认跟随重定向（默认 5 跳），只检查首跳 URL 会被
/// 302 到 169.254.169.254 绕过。这里返回校验过的主机名，调用方
/// 必须关闭重定向，并用固定该主机名的 resolver 再校验一次解析结果，
/// 同时防住 DNS rebinding 与十进制 / 八进制 IP 写法。
fn guard_url(url: &str) -> Result<String, String> {
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return Err("只支持 http:// 或 https:// 开头的公开网址".into());
    }
    let rest = url.splitn(2, "://").nth(1).unwrap_or("");
    let authority = rest.split('/').next().unwrap_or("");
    let authority = authority.rsplit('@').next().unwrap_or("");
    // IPv6 字面量形如 [2606:4700::1111]:443，不能按第一个冒号切断。
    let host = if authority.starts_with('[') {
        authority
            .split_once(']')
            .map(|(h, _)| h.trim_start_matches('['))
            .unwrap_or("")
    } else {
        authority.split(':').next().unwrap_or("")
    }
    .trim_end_matches('.') // 带尾点的 localhost. 会被系统当成 localhost
    .to_lowercase();
    if host.is_empty() {
        return Err("网址缺少主机名".into());
    }
    const BLOCKED: [&str; 8] = [
        "localhost", "127.0.0.1", "0.0.0.0", "::1",
        "169.254.169.254", "metadata.google.internal",
        "metadata.goog", "instance-data",
    ];
    if BLOCKED.contains(&host.as_str())
        || host.ends_with(".localhost")
        || host.ends_with(".local")
        || host.ends_with(".internal")
        || host.ends_with(".home.arpa")
    {
        return Err("出于安全考虑，不允许剪藏本机或局域网地址".into());
    }
    // 域名解析后逐个 IP 校验：十进制 / 八进制 IP、DNS 指向内网的公网域名
    // 都在这里被拦下，而不是靠 split('.') 猜是不是私网地址。
    let lookup = if host.contains(':') {
        format!("[{host}]:80")
    } else {
        format!("{host}:80")
    };
    let addrs: Vec<SocketAddr> = lookup
        .to_socket_addrs()
        .map_err(|e| format!("网址解析失败：{e}"))?
        .collect();
    if addrs.is_empty() || !addrs.iter().all(|a| is_public_ip(a.ip())) {
        return Err("出于安全考虑，不允许剪藏本机或局域网地址".into());
    }
    Ok(host)
}

#[tauri::command]
pub async fn fetch_clip(url: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<String, String> {
        let pinned_host = guard_url(&url)?;
        // 关闭自动重定向：每一跳都重新做 guard_url 的成本高且容易漏，
        // 直接不跟随最稳；需要跟随的站点由用户手动打开新链接。
        let agent = ureq::builder()
            .redirects(0)
            .resolver(move |netloc: &str| -> io::Result<Vec<SocketAddr>> {
                // netloc 形如 "example.com:80" 或 "[::1]:443"。
                let host_port = netloc.rsplit_once('@').map(|(_, r)| r).unwrap_or(netloc);
                let host = host_port
                    .strip_prefix('[')
                    .and_then(|s| s.split_once(']').map(|(h, _)| h))
                    .unwrap_or_else(|| host_port.split(':').next().unwrap_or(""));
                let normalized = host.trim_end_matches('.').to_lowercase();
                if normalized != pinned_host {
                    return Err(io::Error::new(
                        ErrorKind::PermissionDenied,
                        "解析目标与校验时的主机不一致",
                    ));
                }
                let lookup = if host_port.starts_with('[') {
                    if host_port.rsplit(']').next().unwrap_or("").starts_with(':') {
                        host_port.to_string()
                    } else {
                        format!("{host_port}:80")
                    }
                } else if host_port.rsplit_once(':').is_some() {
                    host_port.to_string()
                } else {
                    format!("{host_port}:80")
                };
                let addrs: Vec<SocketAddr> = lookup
                    .to_socket_addrs()?
                    .filter(|a| is_public_ip(a.ip()))
                    .collect();
                if addrs.is_empty() {
                    return Err(io::Error::new(
                        ErrorKind::PermissionDenied,
                        "目标地址不在公网范围内",
                    ));
                }
                Ok(addrs)
            })
            .build();
        let body = agent.get(&url)
            .set("User-Agent", "Mozilla/5.0 (compatible; InknoteClipper/1.0)")
            .set("Accept", "text/html,application/xhtml+xml")
            .timeout(std::time::Duration::from_secs(12))
            .call()
            .map_err(|e| format!("抓取失败：{e}"))?
            .into_string()
            .map_err(|e| format!("读取网页失败：{e}"))?;
        if body.len() > 3_000_000 {
            return Err("页面超过 3 MB，请先复制需要的片段再粘贴".into());
        }
        Ok(body)
    })
    .await
    .map_err(|e| format!("剪藏任务失败：{e}"))?
}

/// 自绘标题栏的窗口按钮走自定义 IPC，前端不需要 @tauri-apps/api/window，
/// 于是整包可以打成单个 IIFE（离线 HTML 也能直接双击打开）。
#[tauri::command]
pub fn window_action(app: tauri::AppHandle, action: String) -> Result<(), String> {
    use tauri::Manager;
    let win = app
        .get_webview_window("main")
        .ok_or_else(|| "找不到主窗口".to_string())?;
    match action.as_str() {
        "min" => win.minimize().map_err(|e| e.to_string()),
        "max" => {
            if win.is_maximized().unwrap_or(false) {
                win.unmaximize().map_err(|e| e.to_string())
            } else {
                win.maximize().map_err(|e| e.to_string())
            }
        }
        "close" => win.close().map_err(|e| e.to_string()),
        _ => Err("未知的窗口动作".into()),
    }
}

/// 笔记正文里的外链交给系统默认浏览器，避免 WebView 把应用页面导航走。
#[tauri::command]
pub fn open_url(url: String) -> Result<(), String> {
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return Err("只允许打开 http/https 链接".into());
    }
    // Windows 上直接交给 explorer（内部走 ShellExecute），不经过 cmd.exe。
    // cmd 会做 %VAR% 展开，URL 里的百分号可能被改写；少一层 shell 也少一类注入面。
    #[cfg(target_os = "windows")]
    std::process::Command::new("explorer")
        .arg(&url)
        .spawn()
        .map_err(|e| format!("打开链接失败：{e}"))?;
    #[cfg(target_os = "macos")]
    std::process::Command::new("open")
        .arg(&url)
        .spawn()
        .map_err(|e| e.to_string())?;
    #[cfg(target_os = "linux")]
    std::process::Command::new("xdg-open")
        .arg(&url)
        .spawn()
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn open_data_dir() -> Result<(), String> {
    let path = dir()?;
    #[cfg(target_os = "windows")]
    std::process::Command::new("explorer")
        .arg(&path)
        .spawn()
        .map_err(|e| format!("打开目录失败：{e}"))?;
    #[cfg(target_os = "macos")]
    std::process::Command::new("open")
        .arg(&path)
        .spawn()
        .map_err(|e| e.to_string())?;
    #[cfg(target_os = "linux")]
    std::process::Command::new("xdg-open")
        .arg(&path)
        .spawn()
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// 2.5.9：把附件原样写到临时目录，交给系统默认程序打开。
/// 内嵌预览再怎么还原，也不如 Word / Excel / WPS 自己打开来得 100% 保真，
/// 所以预览弹窗给一个「用本机程序打开」出口；离线 HTML 版没有这层能力，会提示下载。
#[tauri::command]
pub fn open_attachment_temp(name: String, base64_data: String) -> Result<(), String> {
    let bytes = STANDARD
        .decode(base64_data.as_bytes())
        .map_err(|e| format!("附件数据损坏：{e}"))?;
    // 文件名只替换 Windows 不允许的字符，中文 / 空格 / 扩展名都保留，
    // 不然 Office 认不出格式，也没法直接另存。
    let safe: String = name
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
            _ => c,
        })
        .collect();
    let dir = std::env::temp_dir().join("zhijian-preview");
    fs::create_dir_all(&dir).map_err(|e| format!("创建临时目录失败：{e}"))?;
    let path = dir.join(&safe);
    fs::write(&path, bytes).map_err(|e| format!("写入临时文件失败：{e}"))?;

    // 同上：用 explorer 直接打开临时文件，不经 cmd.exe 解析文件名。
    #[cfg(target_os = "windows")]
    std::process::Command::new("explorer")
        .arg(&path)
        .spawn()
        .map_err(|e| format!("打开失败：{e}"))?;
    #[cfg(target_os = "macos")]
    std::process::Command::new("open")
        .arg(&path)
        .spawn()
        .map_err(|e| format!("打开失败：{e}"))?;
    #[cfg(target_os = "linux")]
    std::process::Command::new("xdg-open")
        .arg(&path)
        .spawn()
        .map_err(|e| format!("打开失败：{e}"))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 剪藏地址校验：本机 / 内网 / 云元数据 / 十进制 IP 写法都必须被挡住。
    /// 用 IP 字面量测试，避免测试依赖外网 DNS。
    #[test]
    fn guard_url_blocks_private_and_metadata_targets() {
        for url in [
            "http://127.0.0.1/latest/meta-data/",
            "http://localhost:8080/",
            "http://LOCALHOST./",
            "http://169.254.169.254/latest/meta-data/",
            "http://metadata.google.internal/",
            "http://10.1.2.3/",
            "http://192.168.1.1/",
            "http://172.16.0.1/",
            "http://100.64.0.1/",
            "http://2130706433/", // 十进制写法等价于 127.0.0.1
            "file:///C:/Windows/win.ini",
        ] {
            assert!(guard_url(url).is_err(), "不应允许剪藏：{url}");
        }
        assert!(guard_url("https://8.8.8.8/").is_ok(), "公网 IP 应放行");
        assert!(
            guard_url("https://[2606:4700:4700::1111]/").is_ok(),
            "公网 IPv6 字面量应放行",
        );
    }

    #[test]
    fn safe_name_avoids_windows_reserved_names() {
        assert_eq!(safe_name("CON"), "_CON");
        assert_eq!(safe_name("com1.txt"), "_com1.txt");
        assert_eq!(safe_name("报告."), "报告");
        assert_eq!(safe_name("a/b\\c:d"), "a-b-c-d");
        assert_eq!(safe_name("   "), "未命名笔记");
    }

    #[test]
    fn public_ip_check_covers_cgnat_and_ipv6() {
        assert!(is_public_ip("8.8.8.8".parse().unwrap()));
        assert!(!is_public_ip("0.0.0.0".parse().unwrap()));
        assert!(!is_public_ip("100.64.1.1".parse().unwrap()));
        assert!(!is_public_ip("198.18.0.1".parse().unwrap()));
        assert!(!is_public_ip("::1".parse().unwrap()));
        assert!(!is_public_ip("fe80::1".parse().unwrap()));
        assert!(!is_public_ip("fc00::1".parse().unwrap()));
        assert!(is_public_ip("2606:4700:4700::1111".parse().unwrap()));
    }

    /// 数据目录切换必须：可写校验通过、复制存档与镜像、旧目录保留、配置落盘、可恢复默认。
    #[test]
    fn data_dir_switch_copies_without_losing_old_data() {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis();
        let base = std::env::temp_dir().join(format!("zhijian-dir-test-{stamp}"));
        let old = base.join("old");
        let new = base.join("new");
        fs::create_dir_all(old.join("notes")).unwrap();
        fs::write(old.join("workspace.json"), r#"{"version":1,"notes":[]}"#).unwrap();
        fs::write(old.join("notes").join("a.md"), "# 一篇笔记\n").unwrap();

        let cfg = base.join("zhijian.conf");
        let _ = CONFIG_PATH.set(cfg.clone());
        *DATA_DIR.write().unwrap() = Some(old.clone());

        let returned = set_data_dir(new.to_string_lossy().to_string()).unwrap();
        assert_eq!(PathBuf::from(returned), new);
        assert!(new.join("workspace.json").exists(), "新目录应有存档");
        assert!(new.join("notes").join("a.md").exists(), "新目录应有笔记镜像");
        assert!(old.join("workspace.json").exists(), "旧目录必须保留可回退");
        assert_eq!(fs::read_to_string(&cfg).unwrap(), new.to_string_lossy());
        assert_eq!(dir().unwrap(), new, "应已热切换到新目录");

        let default = reset_data_dir().unwrap();
        assert_eq!(PathBuf::from(default), base);
        assert!(!cfg.exists(), "恢复默认应删除配置");
        assert_eq!(dir().unwrap(), base);

        // 路线 A：富文本笔记应同时写 .html 与 .md 镜像，
        // 且 __markdownMirrors 只是传输字段，不能落进 workspace.json。
        let mirror_root = base.join("mirrors");
        *DATA_DIR.write().unwrap() = Some(mirror_root.clone());
        // 用三个 # 包 raw string：内容里的 "## 会提前终止 r#"..."#。
        let payload = r###"{"version":1,"notes":[{"id":"n1","title":"富文本笔记","mode":"rich","content":"<h2>标题</h2><p>正文</p>","tags":[],"attachments":[],"trashed":false}],"__markdownMirrors":{"n1":"## 标题\n\n正文"}}"###;
        save_workspace(payload.to_string()).unwrap();
        let saved = fs::read_to_string(mirror_root.join("workspace.json")).unwrap();
        assert!(!saved.contains("__markdownMirrors"), "临时字段不能落盘");
        assert!(mirror_root.join("notes").join("富文本笔记-1n.html").exists());
        let md_path = mirror_root.join("notes").join("富文本笔记-1n.md");
        assert!(md_path.exists(), "富文本笔记也要有 .md 镜像");
        assert!(fs::read_to_string(&md_path).unwrap().contains("## 标题"));

        // 用户手动放进 notes/ 的文件不能被镜像清理误删；
        // 应用自己生成、这次不再需要的镜像则应被清掉。
        let user_file = mirror_root.join("notes").join("我的补充笔记.md");
        fs::write(&user_file, "# 我自己写的\n").unwrap();
        save_workspace(r#"{"version":1,"notes":[]}"#.to_string()).unwrap();
        assert!(user_file.exists(), "用户自己的文件必须保留");
        assert!(!md_path.exists(), "不再需要的镜像应被清理");

        let _ = fs::remove_dir_all(&base);
    }

    /// 空路径必须被拒绝，且不能把当前目录改坏。
    #[test]
    fn rejects_empty_data_dir() {
        let before = dir().ok();
        assert!(set_data_dir("   ".to_string()).is_err());
        assert_eq!(dir().ok(), before);
    }
}

//! Runs inside a throwaway headless Chrome container: drives Chrome over the
//! DevTools protocol, tries each candidate URL until one serves a page, loads
//! that one at desktop and phone size, and writes `desktop.png`, `mobile.png`
//! and `summary.json` (also printed on stdout).

use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::PathBuf;
use std::process::ExitCode;
use std::time::{Duration, Instant};

use base64::Engine;
use serde_json::{json, Value};
use tungstenite::stream::MaybeTlsStream;
use tungstenite::{Message, WebSocket};

const DEVTOOLS: &str = "127.0.0.1:9223";
const DESKTOP_UA: &str = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 DokployPreview/1";
const MOBILE_UA: &str = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1 DokployPreview/1";

struct Viewport {
    name: &'static str,
    width: u32,
    height: u32,
    scale: f64,
    mobile: bool,
    user_agent: &'static str,
}

const VIEWPORTS: [Viewport; 2] = [
    Viewport { name: "desktop", width: 1440, height: 900, scale: 1.0, mobile: false, user_agent: DESKTOP_UA },
    Viewport { name: "mobile", width: 390, height: 844, scale: 2.0, mobile: true, user_agent: MOBILE_UA },
];

struct Cdp {
    socket: WebSocket<MaybeTlsStream<TcpStream>>,
    next_id: u64,
    session: Option<String>,
    events: Vec<Value>,
    /// (loaderId, HTTP status) of each main-document response seen.
    documents: Vec<(String, u64)>,
}

impl Cdp {
    fn connect(deadline: Instant) -> Result<Self, String> {
        let url = loop {
            match browser_url() {
                Ok(url) => break url,
                Err(error) if Instant::now() >= deadline => return Err(format!("Chrome did not start: {error}")),
                Err(_) => std::thread::sleep(Duration::from_millis(200)),
            }
        };
        let (socket, _) = tungstenite::connect(url.as_str()).map_err(|e| format!("cannot open DevTools: {e}"))?;
        if let MaybeTlsStream::Plain(stream) = socket.get_ref() {
            stream.set_read_timeout(Some(Duration::from_millis(500))).ok();
        }
        Ok(Self { socket, next_id: 0, session: None, events: Vec::new(), documents: Vec::new() })
    }

    fn call(&mut self, method: &str, params: Value, deadline: Instant) -> Result<Value, String> {
        self.next_id += 1;
        let id = self.next_id;
        let mut message = json!({ "id": id, "method": method, "params": params });
        if let Some(session) = &self.session {
            message["sessionId"] = json!(session);
        }
        self.socket
            .send(Message::text(message.to_string()))
            .map_err(|e| format!("{method}: {e}"))?;
        loop {
            let reply = self.read(deadline).map_err(|e| format!("{method}: {e}"))?;
            if reply.get("id").and_then(Value::as_u64) == Some(id) {
                if let Some(error) = reply.get("error") {
                    return Err(format!("{method}: {}", error["message"].as_str().unwrap_or("failed")));
                }
                return Ok(reply["result"].clone());
            }
            if reply.get("method").is_some() {
                self.note(reply);
            }
        }
    }

    fn read(&mut self, deadline: Instant) -> Result<Value, String> {
        loop {
            if Instant::now() >= deadline {
                return Err("timed out".into());
            }
            match self.socket.read() {
                Ok(Message::Text(text)) => return serde_json::from_str(&text).map_err(|e| e.to_string()),
                Ok(_) => continue,
                Err(tungstenite::Error::Io(e))
                    if matches!(e.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut) =>
                {
                    continue
                }
                Err(e) => return Err(e.to_string()),
            }
        }
    }

    /// Waits for an event, returning false when the deadline passes first.
    fn wait_for(&mut self, method: &str, deadline: Instant) -> bool {
        loop {
            if let Some(index) = self.events.iter().position(|e| e["method"] == method) {
                self.events.drain(..=index);
                return true;
            }
            match self.read(deadline) {
                Ok(event) if event.get("method").is_some() => self.note(event),
                Ok(_) => {}
                Err(_) => return false,
            }
        }
    }

    fn note(&mut self, event: Value) {
        if event["method"] == "Network.responseReceived" && event["params"]["type"] == "Document" {
            if let (Some(loader), Some(status)) =
                (event["params"]["loaderId"].as_str(), event["params"]["response"]["status"].as_u64())
            {
                self.documents.push((loader.to_owned(), status));
            }
        }
        self.events.push(event);
    }

    fn status_of(&self, loader: &str) -> Option<u64> {
        self.documents.iter().find(|(id, _)| id == loader).map(|(_, status)| *status)
    }

    /// Navigates and waits for load, giving the document's HTTP status.
    fn load(&mut self, url: &str, deadline: Instant) -> Result<Option<u64>, String> {
        self.events.clear();
        self.documents.clear();
        let navigation = self.call("Page.navigate", json!({ "url": url }), deadline)?;
        if let Some(error) = navigation["errorText"].as_str().filter(|e| !e.is_empty()) {
            return Err(error.to_owned());
        }
        // A page that never fires load (a stuck third-party script) is still captured as it stands.
        self.wait_for("Page.loadEventFired", deadline);
        Ok(navigation["loaderId"].as_str().and_then(|loader| self.status_of(loader)))
    }
}

fn browser_url() -> Result<String, String> {
    let mut stream = TcpStream::connect(DEVTOOLS).map_err(|e| e.to_string())?;
    stream.set_read_timeout(Some(Duration::from_secs(2))).ok();
    write!(stream, "GET /json/version HTTP/1.1\r\nHost: {DEVTOOLS}\r\nConnection: close\r\n\r\n").map_err(|e| e.to_string())?;
    // Chrome keeps the connection open, so read until the body is as long as Content-Length says.
    let mut response = Vec::new();
    let mut chunk = [0u8; 4096];
    let body = loop {
        let read = stream.read(&mut chunk).map_err(|e| e.to_string())?;
        if read == 0 {
            return Err("connection closed".into());
        }
        response.extend_from_slice(&chunk[..read]);
        let text = String::from_utf8_lossy(&response);
        if let Some((head, body)) = text.split_once("\r\n\r\n") {
            let length = head
                .lines()
                .find_map(|line| line.to_ascii_lowercase().strip_prefix("content-length:").map(|v| v.trim().to_owned()))
                .and_then(|v| v.parse::<usize>().ok())
                .unwrap_or(0);
            if body.len() >= length {
                break body.to_owned();
            }
        }
    };
    let version: Value = serde_json::from_str(&body).map_err(|e| e.to_string())?;
    version["webSocketDebuggerUrl"].as_str().map(str::to_owned).ok_or_else(|| "no DevTools URL".into())
}

struct Args {
    urls: Vec<String>,
    out_dir: PathBuf,
    settle: Duration,
    wait: Duration,
    timeout: Duration,
}

/// SHOT_URLS (one per line) wins over SHOT_URL, which wins over a URL argument.
fn candidate_urls(env_urls: Option<&str>, env_url: Option<&str>, argument: Option<&str>) -> Vec<String> {
    let source = env_urls.filter(|v| !v.trim().is_empty()).or(env_url.filter(|v| !v.trim().is_empty())).or(argument);
    let mut urls: Vec<String> = Vec::new();
    for url in source.unwrap_or_default().lines().map(str::trim) {
        if (url.starts_with("http://") || url.starts_with("https://")) && !urls.iter().any(|u| u == url) {
            urls.push(url.to_owned());
        }
    }
    urls
}

fn parse_args() -> Result<Args, String> {
    let usage = "usage: dokploy-shot [url] <out-dir> [--settle ms] [--wait ms] [--timeout ms] (or SHOT_URLS / SHOT_URL)";
    let mut positional = Vec::new();
    let mut settle = 1500;
    let mut wait = 60_000;
    let mut timeout = 30_000;
    let mut it = std::env::args().skip(1);
    while let Some(arg) = it.next() {
        match arg.as_str() {
            "--settle" => settle = it.next().and_then(|v| v.parse().ok()).ok_or("--settle needs milliseconds")?,
            "--wait" => wait = it.next().and_then(|v| v.parse().ok()).ok_or("--wait needs milliseconds")?,
            "--timeout" => timeout = it.next().and_then(|v| v.parse().ok()).ok_or("--timeout needs milliseconds")?,
            _ => positional.push(arg),
        }
    }
    let (argument, out_dir) = match positional.as_slice() {
        [out_dir] => (None, out_dir.clone()),
        [url, out_dir] => (Some(url.as_str()), out_dir.clone()),
        _ => return Err(usage.to_string()),
    };
    let urls = candidate_urls(
        std::env::var("SHOT_URLS").ok().as_deref(),
        std::env::var("SHOT_URL").ok().as_deref(),
        argument,
    );
    if urls.is_empty() {
        return Err("no http:// or https:// URL to load".into());
    }
    Ok(Args {
        urls,
        out_dir: out_dir.into(),
        settle: Duration::from_millis(settle),
        wait: Duration::from_millis(wait),
        timeout: Duration::from_millis(timeout),
    })
}

const ATTEMPT: Duration = Duration::from_secs(15);
const EMPTY_HTML: &str = "<html><head></head><body></body></html>";
const HTML_EXPRESSION: &str = "document.documentElement ? document.documentElement.outerHTML.slice(0, 4096) : ''";

/// True when the page holds more than the empty document Chrome makes of an empty response.
fn has_content(html: &str) -> bool {
    let compact: String = html.split_whitespace().collect();
    !compact.is_empty() && compact != EMPTY_HTML
}

enum Verdict {
    Good,
    /// Answers, but with a client error; used only when nothing answers better.
    Fallback,
    Bad(String),
}

fn judge(status: Option<u64>, html: &str) -> Verdict {
    match status {
        Some(code) if code >= 500 => Verdict::Bad(format!("HTTP {code}")),
        _ if !has_content(html) => Verdict::Bad("empty page".into()),
        Some(code) if code >= 400 => Verdict::Fallback,
        _ => Verdict::Good,
    }
}

struct Pick {
    url: String,
    status: Option<u64>,
}

/// Tries the candidates in order, round after round until `wait` runs out, so
/// a service that is still starting gets its chance.
fn pick(cdp: &mut Cdp, urls: &[String], wait: Duration) -> Result<Pick, Value> {
    let give_up = Instant::now() + wait;
    let mut tried: Vec<(String, String)> = Vec::new();
    loop {
        let mut fallback: Option<Pick> = None;
        for url in urls {
            let deadline = (Instant::now() + ATTEMPT).min(give_up.max(Instant::now() + Duration::from_secs(2)));
            let outcome = cdp.load(url, deadline).and_then(|status| {
                let html = cdp
                    .call("Runtime.evaluate", json!({ "expression": HTML_EXPRESSION, "returnByValue": true }), deadline)?;
                Ok((status, html["result"]["value"].as_str().unwrap_or_default().to_owned()))
            });
            let reason = match outcome {
                Ok((status, html)) => match judge(status, &html) {
                    Verdict::Good => return Ok(Pick { url: url.clone(), status }),
                    Verdict::Fallback => {
                        fallback = fallback.or(Some(Pick { url: url.clone(), status }));
                        continue;
                    }
                    Verdict::Bad(reason) => reason,
                },
                Err(reason) => reason,
            };
            tried.retain(|(u, _)| u != url);
            tried.push((url.clone(), reason));
        }
        if let Some(found) = fallback {
            return Ok(found);
        }
        if Instant::now() + Duration::from_secs(2) >= give_up {
            let tried: Vec<Value> = tried.into_iter().map(|(url, error)| json!({ "url": url, "error": error })).collect();
            return Err(json!({ "error": "Nothing answered over HTTP", "unreachable": true, "tried": tried }));
        }
        std::thread::sleep(Duration::from_secs(2));
    }
}

fn run(args: Args) -> Result<Value, Value> {
    let fail = |message: String| json!({ "error": message });
    std::fs::create_dir_all(&args.out_dir).map_err(|e| fail(e.to_string()))?;
    let mut cdp = Cdp::connect(Instant::now() + Duration::from_secs(20)).map_err(fail)?;
    let setup = Instant::now() + Duration::from_secs(10);
    let target = cdp.call("Target.createTarget", json!({ "url": "about:blank" }), setup).map_err(fail)?;
    let attached = cdp
        .call("Target.attachToTarget", json!({ "targetId": target["targetId"], "flatten": true }), setup)
        .map_err(fail)?;
    cdp.session = attached["sessionId"].as_str().map(str::to_owned);
    cdp.call("Page.enable", json!({}), setup).map_err(fail)?;
    cdp.call("Network.enable", json!({}), setup).map_err(fail)?;
    cdp.call("Network.setUserAgentOverride", json!({ "userAgent": DESKTOP_UA }), setup).map_err(fail)?;

    let chosen = pick(&mut cdp, &args.urls, args.wait)?;
    shoot(&mut cdp, &args, &chosen).map_err(fail)
}

fn shoot(cdp: &mut Cdp, args: &Args, chosen: &Pick) -> Result<Value, String> {
    let deadline = Instant::now() + args.timeout;
    let mut status = chosen.status;
    let mut title = String::new();
    for viewport in &VIEWPORTS {
        cdp.call(
            "Emulation.setDeviceMetricsOverride",
            json!({ "width": viewport.width, "height": viewport.height, "deviceScaleFactor": viewport.scale, "mobile": viewport.mobile }),
            deadline,
        )?;
        cdp.call("Emulation.setTouchEmulationEnabled", json!({ "enabled": viewport.mobile }), deadline)?;
        cdp.call("Network.setUserAgentOverride", json!({ "userAgent": viewport.user_agent }), deadline)?;

        let loaded = cdp.load(&chosen.url, deadline).map_err(|e| format!("cannot load the page: {e}"))?;
        status = status.or(loaded);
        std::thread::sleep(args.settle.min(deadline.saturating_duration_since(Instant::now())));

        if title.is_empty() {
            let evaluated = cdp.call("Runtime.evaluate", json!({ "expression": "document.title", "returnByValue": true }), deadline)?;
            title = evaluated["result"]["value"].as_str().unwrap_or_default().chars().take(200).collect();
        }

        let shot = cdp.call("Page.captureScreenshot", json!({ "format": "png" }), deadline)?;
        let png = base64::engine::general_purpose::STANDARD
            .decode(shot["data"].as_str().unwrap_or_default())
            .map_err(|e| format!("bad preview image data: {e}"))?;
        std::fs::write(args.out_dir.join(format!("{}.png", viewport.name)), png).map_err(|e| e.to_string())?;
    }

    Ok(json!({ "status": status, "title": title, "url": chosen.url }))
}

fn main() -> ExitCode {
    let (summary, code) = match parse_args() {
        Ok(args) => {
            let out_dir = args.out_dir.clone();
            let (summary, code) = match run(args) {
                Ok(summary) => (summary, ExitCode::SUCCESS),
                Err(summary) => (summary, ExitCode::from(2)),
            };
            std::fs::write(out_dir.join("summary.json"), summary.to_string()).ok();
            (summary, code)
        }
        Err(message) => (json!({ "error": message }), ExitCode::from(2)),
    };
    println!("{summary}");
    code
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn urls_come_from_shot_urls_first() {
        let urls = candidate_urls(Some("http://10.0.1.5:3000/\n\nftp://x\n https://a.example/ \nhttp://10.0.1.5:3000/"), Some("http://other/"), None);
        assert_eq!(urls, ["http://10.0.1.5:3000/", "https://a.example/"]);
    }

    #[test]
    fn shot_url_and_the_argument_still_work() {
        assert_eq!(candidate_urls(None, Some("https://a.example/"), Some("http://b/")), ["https://a.example/"]);
        assert_eq!(candidate_urls(Some("  "), None, Some("http://b/")), ["http://b/"]);
        assert!(candidate_urls(None, None, Some("file:///etc/passwd")).is_empty());
    }

    #[test]
    fn an_empty_document_has_no_content() {
        assert!(!has_content(""));
        assert!(!has_content("<html><head></head>\n<body>\n</body></html>"));
        assert!(has_content("<html><head></head><body><div id=\"root\"></div></body></html>"));
    }

    #[test]
    fn server_errors_and_empty_pages_are_skipped() {
        let page = "<html><head><title>x</title></head><body>hi</body></html>";
        assert!(matches!(judge(Some(200), page), Verdict::Good));
        assert!(matches!(judge(None, page), Verdict::Good));
        assert!(matches!(judge(Some(302), page), Verdict::Good));
        assert!(matches!(judge(Some(404), page), Verdict::Fallback));
        assert!(matches!(judge(Some(502), page), Verdict::Bad(ref r) if r == "HTTP 502"));
        assert!(matches!(judge(Some(200), EMPTY_HTML), Verdict::Bad(_)));
    }
}

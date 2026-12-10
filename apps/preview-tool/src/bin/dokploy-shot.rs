//! Runs inside a throwaway headless Chrome container: drives Chrome over the
//! DevTools protocol, loads one URL at desktop and phone size, and writes
//! `desktop.png` and `mobile.png` plus a JSON summary on stdout.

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
    status: Option<u64>,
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
        Ok(Self { socket, next_id: 0, session: None, events: Vec::new(), status: None })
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
        if self.status.is_none()
            && event["method"] == "Network.responseReceived"
            && event["params"]["type"] == "Document"
        {
            self.status = event["params"]["response"]["status"].as_u64();
        }
        self.events.push(event);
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
    url: String,
    out_dir: PathBuf,
    settle: Duration,
    timeout: Duration,
}

fn parse_args() -> Result<Args, String> {
    let usage = "usage: dokploy-shot <url> <out-dir> [--settle ms] [--timeout ms]";
    let mut positional = Vec::new();
    let mut settle = 1500;
    let mut timeout = 30_000;
    let mut it = std::env::args().skip(1);
    while let Some(arg) = it.next() {
        match arg.as_str() {
            "--settle" => settle = it.next().and_then(|v| v.parse().ok()).ok_or("--settle needs milliseconds")?,
            "--timeout" => timeout = it.next().and_then(|v| v.parse().ok()).ok_or("--timeout needs milliseconds")?,
            _ => positional.push(arg),
        }
    }
    let [url, out_dir] = <[String; 2]>::try_from(positional).map_err(|_| usage.to_string())?;
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err("url must start with http:// or https://".into());
    }
    Ok(Args { url, out_dir: out_dir.into(), settle: Duration::from_millis(settle), timeout: Duration::from_millis(timeout) })
}

fn run(args: Args) -> Result<Value, String> {
    let deadline = Instant::now() + args.timeout;
    std::fs::create_dir_all(&args.out_dir).map_err(|e| e.to_string())?;
    let mut cdp = Cdp::connect(deadline)?;

    let target = cdp.call("Target.createTarget", json!({ "url": "about:blank" }), deadline)?;
    let attached = cdp.call(
        "Target.attachToTarget",
        json!({ "targetId": target["targetId"], "flatten": true }),
        deadline,
    )?;
    cdp.session = attached["sessionId"].as_str().map(str::to_owned);
    cdp.call("Page.enable", json!({}), deadline)?;
    cdp.call("Network.enable", json!({}), deadline)?;

    let mut status = None;
    let mut title = String::new();
    for viewport in &VIEWPORTS {
        cdp.call(
            "Emulation.setDeviceMetricsOverride",
            json!({ "width": viewport.width, "height": viewport.height, "deviceScaleFactor": viewport.scale, "mobile": viewport.mobile }),
            deadline,
        )?;
        cdp.call("Emulation.setTouchEmulationEnabled", json!({ "enabled": viewport.mobile }), deadline)?;
        cdp.call("Network.setUserAgentOverride", json!({ "userAgent": viewport.user_agent }), deadline)?;

        cdp.events.clear();
        let navigation = cdp.call("Page.navigate", json!({ "url": args.url }), deadline)?;
        if let Some(error) = navigation["errorText"].as_str().filter(|e| !e.is_empty()) {
            return Err(format!("cannot load the page: {error}"));
        }
        // A page that never fires load (a stuck third-party script) is still captured as it stands.
        cdp.wait_for("Page.loadEventFired", deadline);
        status = status.or(cdp.status.take());
        std::thread::sleep(args.settle.min(deadline.saturating_duration_since(Instant::now())));

        if title.is_empty() {
            let evaluated = cdp.call("Runtime.evaluate", json!({ "expression": "document.title", "returnByValue": true }), deadline)?;
            title = evaluated["result"]["value"].as_str().unwrap_or_default().chars().take(200).collect();
        }

        let shot = cdp.call("Page.captureScreenshot", json!({ "format": "png" }), deadline)?;
        let png = base64::engine::general_purpose::STANDARD
            .decode(shot["data"].as_str().unwrap_or_default())
            .map_err(|e| format!("bad screenshot data: {e}"))?;
        std::fs::write(args.out_dir.join(format!("{}.png", viewport.name)), png).map_err(|e| e.to_string())?;
    }

    Ok(json!({ "status": status, "title": title }))
}

fn main() -> ExitCode {
    let (summary, code) = match parse_args() {
        Ok(args) => {
            let out_dir = args.out_dir.clone();
            let (summary, code) = match run(args) {
                Ok(summary) => (summary, ExitCode::SUCCESS),
                Err(message) => (json!({ "error": message }), ExitCode::from(2)),
            };
            std::fs::write(out_dir.join("summary.json"), summary.to_string()).ok();
            (summary, code)
        }
        Err(message) => (json!({ "error": message }), ExitCode::from(2)),
    };
    println!("{summary}");
    code
}

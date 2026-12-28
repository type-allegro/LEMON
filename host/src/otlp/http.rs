//! The HTTP/1.1 server of the OTLP receiver (docs/extension.md section 21.3): request line,
//! headers, `Content-Length` or chunked bodies up to 8 MiB, keep-alive. Only what OTLP over HTTP
//! needs; no other crate.
use super::{State, map, token};
use serde_json::{Value, json};
use std::{
    sync::{Arc, atomic::Ordering},
    time::Duration,
};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    net::TcpListener,
    sync::Semaphore,
    time::timeout,
};

/// The largest body a request may carry.
pub const MAX_BODY: usize = 8 * 1024 * 1024;
/// The largest request line and header section.
const MAX_HEAD: usize = 32 * 1024;
/// Connections served at once.
const MAX_CONNECTIONS: usize = 64;
/// How long a client may take to send the head, and then the body, and how long an idle
/// connection is kept.
const HEAD_WAIT: Duration = Duration::from_secs(10);
const BODY_WAIT: Duration = Duration::from_secs(30);
const IDLE_WAIT: Duration = Duration::from_secs(60);

/// Accepts connections until the task is aborted.
pub(super) async fn accept(listener: TcpListener, state: Arc<State>) {
    let slots = Arc::new(Semaphore::new(MAX_CONNECTIONS));
    loop {
        let Ok((stream, peer)) = listener.accept().await else {
            // A failed accept (too many open files, a reset) must not end the receiver.
            tokio::time::sleep(Duration::from_millis(50)).await;
            continue;
        };
        if !peer.ip().is_loopback() {
            continue;
        }
        let Ok(permit) = Arc::clone(&slots).try_acquire_owned() else {
            continue;
        };
        let state = Arc::clone(&state);
        tokio::spawn(async move {
            let _ = stream.set_nodelay(true);
            serve(stream, &state).await;
            drop(permit);
        });
    }
}

/// What a request asked.
struct Head {
    method: String,
    path: String,
    authorization: Option<String>,
    content_type: Option<String>,
    content_encoding: Option<String>,
    length: Option<usize>,
    chunked: bool,
    expect_continue: bool,
    close: bool,
}

/// A refusal: status, reason and the sentence of the JSON body.
struct Refusal {
    status: u16,
    reason: &'static str,
    message: &'static str,
}

const BAD_REQUEST: Refusal = Refusal {
    status: 400,
    reason: "Bad Request",
    message: "The request is not valid HTTP.",
};
const UNAUTHORIZED: Refusal = Refusal {
    status: 401,
    reason: "Unauthorized",
    message: "A bearer token is required.",
};
const NOT_FOUND: Refusal = Refusal {
    status: 404,
    reason: "Not Found",
    message: "The receiver answers /v1/logs, /v1/metrics and /v1/traces.",
};
const NOT_ALLOWED: Refusal = Refusal {
    status: 405,
    reason: "Method Not Allowed",
    message: "Use POST.",
};
const TOO_LARGE: Refusal = Refusal {
    status: 413,
    reason: "Payload Too Large",
    message: "A body is at most 8 MiB.",
};
const UNSUPPORTED: Refusal = Refusal {
    status: 415,
    reason: "Unsupported Media Type",
    message: "Send application/json (the OTLP JSON encoding) without a content encoding.",
};
const NOT_JSON: Refusal = Refusal {
    status: 400,
    reason: "Bad Request",
    message: "The body is not valid OTLP JSON.",
};
const TOO_SLOW: Refusal = Refusal {
    status: 408,
    reason: "Request Timeout",
    message: "The request took too long.",
};

async fn serve<S: AsyncRead + AsyncWrite + Unpin>(mut stream: S, state: &Arc<State>) {
    let mut buffered: Vec<u8> = Vec::new();
    let mut first = true;
    loop {
        let wait = if first { HEAD_WAIT } else { IDLE_WAIT };
        first = false;
        let head = match timeout(wait, read_head(&mut stream, &mut buffered)).await {
            Ok(Ok(Some(head))) => head,
            // The client closed the connection, or sent nothing in time.
            Ok(Ok(None)) | Err(_) => return,
            Ok(Err(refusal)) => {
                state.rejected.fetch_add(1, Ordering::Relaxed);
                let _ = respond(&mut stream, &refusal, true).await;
                return;
            }
        };
        let close = head.close;
        match handle(&mut stream, &mut buffered, head, state).await {
            Ok(()) => {
                state.received.fetch_add(1, Ordering::Relaxed);
                if respond_ok(&mut stream, close).await.is_err() || close {
                    return;
                }
            }
            Err(refusal) => {
                state.rejected.fetch_add(1, Ordering::Relaxed);
                // The body of a refused request may be unread: the connection ends with it.
                let _ = respond(&mut stream, &refusal, true).await;
                return;
            }
        }
    }
}

/// Reads one request head. `None` when the connection ended before a request began.
async fn read_head<S: AsyncRead + Unpin>(
    stream: &mut S,
    buffered: &mut Vec<u8>,
) -> Result<Option<Head>, Refusal> {
    let end = loop {
        if let Some(at) = find(buffered, b"\r\n\r\n") {
            break at;
        }
        if buffered.len() > MAX_HEAD {
            return Err(BAD_REQUEST);
        }
        let mut chunk = [0u8; 4096];
        match stream.read(&mut chunk).await {
            Ok(0) | Err(_) => {
                return if buffered.is_empty() {
                    Ok(None)
                } else {
                    Err(BAD_REQUEST)
                };
            }
            Ok(n) => buffered.extend_from_slice(&chunk[..n]),
        }
    };
    let raw: Vec<u8> = buffered.drain(..end + 4).collect();
    let text = std::str::from_utf8(&raw[..end]).map_err(|_| BAD_REQUEST)?;
    let mut lines = text.split("\r\n");
    let request = lines.next().ok_or(BAD_REQUEST)?;
    let mut parts = request.split(' ');
    let (method, target, version) = (
        parts.next().ok_or(BAD_REQUEST)?,
        parts.next().ok_or(BAD_REQUEST)?,
        parts.next().ok_or(BAD_REQUEST)?,
    );
    if parts.next().is_some() || !version.starts_with("HTTP/1.") || !target.starts_with('/') {
        return Err(BAD_REQUEST);
    }
    let mut head = Head {
        method: method.to_owned(),
        path: target.split(['?', '#']).next().unwrap_or("/").to_owned(),
        authorization: None,
        content_type: None,
        content_encoding: None,
        length: None,
        chunked: false,
        expect_continue: false,
        close: version == "HTTP/1.0",
    };
    for line in lines {
        let (name, value) = line.split_once(':').ok_or(BAD_REQUEST)?;
        let value = value.trim();
        match name.trim().to_ascii_lowercase().as_str() {
            "authorization" => head.authorization = Some(value.to_owned()),
            "content-type" => head.content_type = Some(value.to_owned()),
            "content-encoding" => head.content_encoding = Some(value.to_owned()),
            "content-length" => {
                let length: usize = value.parse().map_err(|_| BAD_REQUEST)?;
                if head.length.is_some_and(|known| known != length) {
                    return Err(BAD_REQUEST);
                }
                head.length = Some(length);
            }
            "transfer-encoding" => {
                if value.eq_ignore_ascii_case("chunked") {
                    head.chunked = true;
                } else {
                    return Err(UNSUPPORTED);
                }
            }
            "expect" => head.expect_continue = value.eq_ignore_ascii_case("100-continue"),
            "connection" => {
                let value = value.to_ascii_lowercase();
                if value.contains("close") {
                    head.close = true;
                } else if value.contains("keep-alive") {
                    head.close = false;
                }
            }
            _ => {}
        }
    }
    if head.chunked && head.length.is_some() {
        return Err(BAD_REQUEST);
    }
    Ok(Some(head))
}

fn find(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack.windows(needle.len()).position(|w| w == needle)
}

/// The token a request carries: `Authorization: Bearer <token>`.
fn bearer(head: &Head) -> Option<&str> {
    let value = head.authorization.as_deref()?;
    let (scheme, rest) = value.split_once(' ')?;
    scheme.eq_ignore_ascii_case("bearer").then_some(rest.trim())
}

/// Checks one request, reads its body and applies it. Everything is refused before the body is
/// read when the head alone says no.
async fn handle<S: AsyncRead + AsyncWrite + Unpin>(
    stream: &mut S,
    buffered: &mut Vec<u8>,
    head: Head,
    state: &Arc<State>,
) -> Result<(), Refusal> {
    if !bearer(&head).is_some_and(|given| token::same(given, &state.token)) {
        return Err(UNAUTHORIZED);
    }
    let signal = match head.path.as_str() {
        "/v1/logs" => map::Signal::Logs,
        "/v1/metrics" => map::Signal::Metrics,
        "/v1/traces" => map::Signal::Traces,
        _ => return Err(NOT_FOUND),
    };
    if head.method != "POST" {
        return Err(NOT_ALLOWED);
    }
    let json_type = head.content_type.as_deref().is_some_and(|value| {
        value
            .split(';')
            .next()
            .is_some_and(|kind| kind.trim().eq_ignore_ascii_case("application/json"))
    });
    let plain = head
        .content_encoding
        .as_deref()
        .is_none_or(|value| value.is_empty() || value.eq_ignore_ascii_case("identity"));
    if !json_type || !plain {
        return Err(UNSUPPORTED);
    }
    if head.length.is_some_and(|length| length > MAX_BODY) {
        return Err(TOO_LARGE);
    }
    if head.expect_continue
        && stream
            .write_all(b"HTTP/1.1 100 Continue\r\n\r\n")
            .await
            .is_err()
    {
        return Err(TOO_SLOW);
    }
    let body = match timeout(BODY_WAIT, read_body(stream, buffered, &head)).await {
        Ok(result) => result?,
        Err(_) => return Err(TOO_SLOW),
    };
    // A gzip stream with the right headers is still not JSON.
    if body.starts_with(&[0x1f, 0x8b]) {
        return Err(UNSUPPORTED);
    }
    let document: Value = serde_json::from_slice(&body).map_err(|_| NOT_JSON)?;
    if !document.is_object() {
        return Err(NOT_JSON);
    }
    let state = Arc::clone(state);
    tokio::task::spawn_blocking(move || map::apply(&state, signal, &document))
        .await
        .map_err(|_| BAD_REQUEST)
}

async fn read_body<S: AsyncRead + Unpin>(
    stream: &mut S,
    buffered: &mut Vec<u8>,
    head: &Head,
) -> Result<Vec<u8>, Refusal> {
    if head.chunked {
        return read_chunked(stream, buffered).await;
    }
    let length = head.length.unwrap_or(0);
    fill(stream, buffered, length).await?;
    Ok(buffered.drain(..length).collect())
}

/// Reads until `buffered` holds at least `count` bytes.
async fn fill<S: AsyncRead + Unpin>(
    stream: &mut S,
    buffered: &mut Vec<u8>,
    count: usize,
) -> Result<(), Refusal> {
    while buffered.len() < count {
        let mut chunk = [0u8; 16 * 1024];
        match stream.read(&mut chunk).await {
            Ok(0) | Err(_) => return Err(BAD_REQUEST),
            Ok(n) => buffered.extend_from_slice(&chunk[..n]),
        }
    }
    Ok(())
}

/// Reads a line up to `\r\n` out of `buffered`, reading more when needed.
async fn read_line<S: AsyncRead + Unpin>(
    stream: &mut S,
    buffered: &mut Vec<u8>,
) -> Result<String, Refusal> {
    loop {
        if let Some(at) = find(buffered, b"\r\n") {
            let line: Vec<u8> = buffered.drain(..at + 2).collect();
            return String::from_utf8(line[..at].to_vec()).map_err(|_| BAD_REQUEST);
        }
        if buffered.len() > MAX_HEAD {
            return Err(BAD_REQUEST);
        }
        let more = buffered.len() + 1;
        fill(stream, buffered, more).await?;
    }
}

async fn read_chunked<S: AsyncRead + Unpin>(
    stream: &mut S,
    buffered: &mut Vec<u8>,
) -> Result<Vec<u8>, Refusal> {
    let mut body = Vec::new();
    loop {
        let line = read_line(stream, buffered).await?;
        let size = line.split(';').next().unwrap_or("").trim();
        let size = usize::from_str_radix(size, 16).map_err(|_| BAD_REQUEST)?;
        if size == 0 {
            // Trailers end at an empty line.
            while !read_line(stream, buffered).await?.is_empty() {}
            return Ok(body);
        }
        if body.len().saturating_add(size) > MAX_BODY {
            return Err(TOO_LARGE);
        }
        fill(stream, buffered, size + 2).await?;
        body.extend(buffered.drain(..size));
        if buffered.drain(..2).collect::<Vec<u8>>() != b"\r\n" {
            return Err(BAD_REQUEST);
        }
    }
}

async fn write<S: AsyncWrite + Unpin>(
    stream: &mut S,
    status: u16,
    reason: &str,
    body: &str,
    close: bool,
    challenge: bool,
) -> std::io::Result<()> {
    let mut head = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n",
        body.len()
    );
    if challenge {
        head.push_str("WWW-Authenticate: Bearer\r\n");
    }
    head.push_str(if close {
        "Connection: close\r\n\r\n"
    } else {
        "Connection: keep-alive\r\n\r\n"
    });
    stream.write_all(head.as_bytes()).await?;
    stream.write_all(body.as_bytes()).await?;
    stream.flush().await
}

/// `200` with `{}`: `partialSuccess` is omitted.
async fn respond_ok<S: AsyncWrite + Unpin>(stream: &mut S, close: bool) -> std::io::Result<()> {
    write(stream, 200, "OK", "{}", close, false).await
}

async fn respond<S: AsyncWrite + Unpin>(
    stream: &mut S,
    refusal: &Refusal,
    close: bool,
) -> std::io::Result<()> {
    let body = json!({ "error": refusal.message }).to_string();
    write(
        stream,
        refusal.status,
        refusal.reason,
        &body,
        close,
        refusal.status == 401,
    )
    .await
}

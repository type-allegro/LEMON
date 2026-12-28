//! The WebSocket client of the Codex app-server control socket (docs/extension.md section 11.6),
//! written for this host: RFC 6455 handshake and frames, SHA-1 and base64 included, so that the
//! host needs no new crate. The same code decodes masked frames, so a stand-in daemon in the tests
//! uses it too.
use std::io::{self, Read, Write};

/// The GUID RFC 6455 appends to the key.
const GUID: &str = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
/// The longest message the host accepts.
pub const MAX_MESSAGE: usize = 16 * 1024 * 1024;

/// SHA-1 (FIPS 180-1). The handshake needs it; nothing else does.
pub fn sha1(data: &[u8]) -> [u8; 20] {
    let mut h: [u32; 5] = [
        0x6745_2301,
        0xEFCD_AB89,
        0x98BA_DCFE,
        0x1032_5476,
        0xC3D2_E1F0,
    ];
    let mut message = data.to_vec();
    message.push(0x80);
    while message.len() % 64 != 56 {
        message.push(0);
    }
    message.extend_from_slice(&((data.len() as u64) * 8).to_be_bytes());
    for block in message.as_chunks::<64>().0 {
        let mut w = [0u32; 80];
        for (i, word) in block.as_chunks::<4>().0.iter().enumerate() {
            w[i] = u32::from_be_bytes(*word);
        }
        for i in 16..80 {
            w[i] = (w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]).rotate_left(1);
        }
        let [mut a, mut b, mut c, mut d, mut e] = h;
        for (i, word) in w.iter().enumerate() {
            let (f, k) = match i {
                0..=19 => ((b & c) | (!b & d), 0x5A82_7999),
                20..=39 => (b ^ c ^ d, 0x6ED9_EBA1),
                40..=59 => ((b & c) | (b & d) | (c & d), 0x8F1B_BCDC),
                _ => (b ^ c ^ d, 0xCA62_C1D6),
            };
            let next = a
                .rotate_left(5)
                .wrapping_add(f)
                .wrapping_add(e)
                .wrapping_add(k)
                .wrapping_add(*word);
            e = d;
            d = c;
            c = b.rotate_left(30);
            b = a;
            a = next;
        }
        for (slot, value) in h.iter_mut().zip([a, b, c, d, e]) {
            *slot = slot.wrapping_add(value);
        }
    }
    let mut out = [0u8; 20];
    for (chunk, word) in out.as_chunks_mut::<4>().0.iter_mut().zip(h) {
        *chunk = word.to_be_bytes();
    }
    out
}

const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/// Standard base64 with padding.
pub fn base64(data: &[u8]) -> String {
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for chunk in data.chunks(3) {
        let n = (u32::from(chunk[0]) << 16)
            | (u32::from(*chunk.get(1).unwrap_or(&0)) << 8)
            | u32::from(*chunk.get(2).unwrap_or(&0));
        out.push(ALPHABET[(n >> 18) as usize & 63] as char);
        out.push(ALPHABET[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 {
            ALPHABET[(n >> 6) as usize & 63] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            ALPHABET[n as usize & 63] as char
        } else {
            '='
        });
    }
    out
}

/// A fresh `Sec-WebSocket-Key`: 16 random bytes, base64.
pub fn new_key() -> String {
    base64(uuid::Uuid::new_v4().as_bytes())
}

/// The `Sec-WebSocket-Accept` value for `key`.
pub fn accept_of(key: &str) -> String {
    base64(&sha1(format!("{key}{GUID}").as_bytes()))
}

/// The client's upgrade request.
pub fn request(host: &str, key: &str) -> String {
    format!(
        "GET / HTTP/1.1\r\nHost: {host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n"
    )
}

/// The server's answer to `request`.
pub fn response(key: &str) -> String {
    format!(
        "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {}\r\n\r\n",
        accept_of(key)
    )
}

/// Checks the server's answer: `101` and the accept value of `key`.
pub fn check_response(head: &str, key: &str) -> Result<(), String> {
    let mut lines = head.split("\r\n");
    let status = lines.next().unwrap_or("");
    if !status.starts_with("HTTP/1.1 101") {
        return Err(format!("The daemon refused the upgrade: {status}"));
    }
    let accept = lines
        .filter_map(|l| l.split_once(':'))
        .find(|(name, _)| name.trim().eq_ignore_ascii_case("sec-websocket-accept"))
        .map(|(_, value)| value.trim());
    if accept == Some(accept_of(key).as_str()) {
        Ok(())
    } else {
        Err("The daemon's accept value is wrong.".to_owned())
    }
}

/// The key of a client's upgrade request.
pub fn key_of_request(head: &str) -> Option<String> {
    head.split("\r\n")
        .filter_map(|l| l.split_once(':'))
        .find(|(name, _)| name.trim().eq_ignore_ascii_case("sec-websocket-key"))
        .map(|(_, value)| value.trim().to_owned())
}

pub const TEXT: u8 = 0x1;
pub const CLOSE: u8 = 0x8;
pub const PING: u8 = 0x9;
pub const PONG: u8 = 0xA;

/// One frame with FIN set. A client masks (`mask` is `Some`), a server does not.
pub fn encode(opcode: u8, payload: &[u8], mask: Option<[u8; 4]>) -> Vec<u8> {
    let mut out = vec![0x80 | opcode];
    let flag = if mask.is_some() { 0x80 } else { 0 };
    match payload.len() {
        n if n <= 125 => out.push(flag | n as u8),
        n if n <= 65_535 => {
            out.push(flag | 126);
            out.extend_from_slice(&(n as u16).to_be_bytes());
        }
        n => {
            out.push(flag | 127);
            out.extend_from_slice(&(n as u64).to_be_bytes());
        }
    }
    match mask {
        Some(key) => {
            out.extend_from_slice(&key);
            out.extend(payload.iter().enumerate().map(|(i, b)| b ^ key[i % 4]));
        }
        None => out.extend_from_slice(payload),
    }
    out
}

/// A random masking key.
pub fn new_mask() -> [u8; 4] {
    let bytes = uuid::Uuid::new_v4();
    let b = bytes.as_bytes();
    [b[0], b[1], b[2], b[3]]
}

/// A decoded message: text, or a control frame.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Message {
    Text(String),
    Ping(Vec<u8>),
    Pong(Vec<u8>),
    Close,
}

/// Reads frames from a byte stream. Fragmented text messages are joined; a message above
/// `MAX_MESSAGE` is an error.
#[derive(Debug, Default)]
pub struct Decoder {
    buffer: Vec<u8>,
    partial: Vec<u8>,
}

impl Decoder {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn feed(&mut self, bytes: &[u8]) {
        self.buffer.extend_from_slice(bytes);
    }

    /// The bytes fed and not yet decoded.
    pub fn pending(&self) -> usize {
        self.buffer.len()
    }

    /// The next complete message, `Ok(None)` when more bytes are needed.
    pub fn read_message(&mut self) -> Result<Option<Message>, String> {
        loop {
            let buf = &self.buffer;
            if buf.len() < 2 {
                return Ok(None);
            }
            let fin = buf[0] & 0x80 != 0;
            let opcode = buf[0] & 0x0F;
            let masked = buf[1] & 0x80 != 0;
            let (len, mut at) = match buf[1] & 0x7F {
                126 => {
                    if buf.len() < 4 {
                        return Ok(None);
                    }
                    (usize::from(u16::from_be_bytes([buf[2], buf[3]])), 4)
                }
                127 => {
                    if buf.len() < 10 {
                        return Ok(None);
                    }
                    let mut n = [0u8; 8];
                    n.copy_from_slice(&buf[2..10]);
                    (u64::from_be_bytes(n) as usize, 10)
                }
                n => (usize::from(n), 2),
            };
            if len > MAX_MESSAGE {
                return Err("A WebSocket message is longer than 16 MiB.".to_owned());
            }
            let mask = if masked {
                if buf.len() < at + 4 {
                    return Ok(None);
                }
                let key = [buf[at], buf[at + 1], buf[at + 2], buf[at + 3]];
                at += 4;
                Some(key)
            } else {
                None
            };
            if buf.len() < at + len {
                return Ok(None);
            }
            let mut payload = buf[at..at + len].to_vec();
            if let Some(key) = mask {
                for (i, b) in payload.iter_mut().enumerate() {
                    *b ^= key[i % 4];
                }
            }
            self.buffer.drain(..at + len);
            match opcode {
                PING => return Ok(Some(Message::Ping(payload))),
                PONG => return Ok(Some(Message::Pong(payload))),
                CLOSE => return Ok(Some(Message::Close)),
                0x0 | TEXT | 0x2 => {
                    if self.partial.len() + payload.len() > MAX_MESSAGE {
                        return Err("A WebSocket message is longer than 16 MiB.".to_owned());
                    }
                    self.partial.extend_from_slice(&payload);
                    if fin {
                        let text = String::from_utf8_lossy(&std::mem::take(&mut self.partial))
                            .into_owned();
                        return Ok(Some(Message::Text(text)));
                    }
                }
                other => return Err(format!("Unknown WebSocket opcode {other}.")),
            }
        }
    }
}

/// Reads the HTTP head that ends at the first blank line; bytes after it stay in `rest`.
pub fn read_head<R: Read>(stream: &mut R, rest: &mut Vec<u8>) -> io::Result<String> {
    let mut head = Vec::new();
    let mut byte = [0u8; 1];
    loop {
        if stream.read(&mut byte)? == 0 {
            return Err(io::Error::new(
                io::ErrorKind::UnexpectedEof,
                "closed in the handshake",
            ));
        }
        head.push(byte[0]);
        if head.ends_with(b"\r\n\r\n") {
            break;
        }
        if head.len() > 16 * 1024 {
            return Err(io::Error::other("The handshake head is too long."));
        }
    }
    rest.clear();
    Ok(String::from_utf8_lossy(&head).into_owned())
}

/// Sends the client handshake and reads the answer. `rest` gets the bytes read after the head.
pub fn connect<R: Read, W: Write>(
    reader: &mut R,
    writer: &mut W,
    host: &str,
) -> Result<(), String> {
    let key = new_key();
    writer
        .write_all(request(host, &key).as_bytes())
        .and_then(|()| writer.flush())
        .map_err(|e| e.to_string())?;
    let mut rest = Vec::new();
    let head = read_head(reader, &mut rest).map_err(|e| e.to_string())?;
    check_response(&head, &key)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hex(bytes: &[u8]) -> String {
        bytes.iter().map(|b| format!("{b:02x}")).collect()
    }

    #[test]
    fn c15_the_handshake_key_of_rfc_6455() {
        assert_eq!(
            accept_of("dGhlIHNhbXBsZSBub25jZQ=="),
            "s3pPLMBiTxaQ9kYGzzhZRbK+xOo="
        );
        assert_eq!(
            hex(&sha1(b"abc")),
            "a9993e364706816aba3e25717850c26c9cd0d89d"
        );
        assert_eq!(base64(b"Man"), "TWFu");
        assert_eq!(base64(b"Ma"), "TWE=");
        assert_eq!(base64(b"M"), "TQ==");
        let head = response("dGhlIHNhbXBsZSBub25jZQ==");
        assert!(check_response(&head, "dGhlIHNhbXBsZSBub25jZQ==").is_ok());
        assert!(check_response(&head, "other").is_err());
        assert!(check_response("HTTP/1.1 200 OK\r\n\r\n", "k").is_err());
    }

    #[test]
    fn c15_a_masked_text_frame_is_the_bytes_of_the_rfc() {
        // RFC 6455 section 5.7: a single-frame masked text message "Hello".
        let frame = encode(TEXT, b"Hello", Some([0x37, 0xfa, 0x21, 0x3d]));
        assert_eq!(hex(&frame), "818537fa213d7f9f4d5158");
        // The unmasked one a server sends.
        assert_eq!(hex(&encode(TEXT, b"Hello", None)), "810548656c6c6f");
        // A ping with "Hello".
        assert_eq!(hex(&encode(PING, b"Hello", None)), "890548656c6c6f");
    }

    #[test]
    fn c15_payloads_of_125_126_and_65536_bytes_have_their_length_forms() {
        for (len, head) in [
            (125usize, "817d"),
            (126, "817e007e"),
            (65_535, "817effff"),
            (65_536, "817f0000000000010000"),
        ] {
            let payload = vec![b'x'; len];
            let frame = encode(TEXT, &payload, None);
            assert!(hex(&frame).starts_with(head), "{len}");
            let mut decoder = Decoder::new();
            decoder.feed(&frame);
            assert_eq!(
                decoder.read_message().unwrap(),
                Some(Message::Text("x".repeat(len)))
            );
            // The same, masked.
            let masked = encode(TEXT, &payload, Some([1, 2, 3, 4]));
            let mut decoder = Decoder::new();
            decoder.feed(&masked);
            assert_eq!(
                decoder.read_message().unwrap(),
                Some(Message::Text("x".repeat(len)))
            );
        }
    }

    #[test]
    fn c15_a_split_frame_waits_and_a_ping_is_a_ping() {
        let frame = encode(TEXT, b"{\"a\":1}", None);
        let mut decoder = Decoder::new();
        decoder.feed(&frame[..3]);
        assert_eq!(decoder.read_message().unwrap(), None);
        decoder.feed(&frame[3..]);
        decoder.feed(&encode(PING, b"hi", None));
        assert_eq!(
            decoder.read_message().unwrap(),
            Some(Message::Text("{\"a\":1}".to_owned()))
        );
        assert_eq!(
            decoder.read_message().unwrap(),
            Some(Message::Ping(b"hi".to_vec()))
        );
        assert_eq!(decoder.read_message().unwrap(), None);
    }
}

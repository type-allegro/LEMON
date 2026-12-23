// A small DevTools protocol client for the demo driver (tests/ext/demo.mjs): one WebSocket to the
// browser endpoint of a VS Code this driver started, on 127.0.0.1, with one flattened session per
// target (the workbench page and each webview's frame). Node's own WebSocket and fetch, no
// dependency.

/** Connects to the DevTools port of 127.0.0.1, or to a Node inspector's; resolves the client. */
export async function connect(port) {
  const ask = async (path) => (await fetch(`http://127.0.0.1:${port}/json/${path}`)).json();
  // Chromium names its one endpoint in "version", Node its one program in "list".
  const address =
    (await ask("version")).webSocketDebuggerUrl ?? (await ask("list"))[0].webSocketDebuggerUrl;
  const socket = new WebSocket(address);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = () => reject(new Error("The DevTools port refused the connection."));
  });
  return new Client(socket);
}

export class Client {
  constructor(socket) {
    this.socket = socket;
    this.next = 1;
    this.waiting = new Map();
    this.closed = false;
    socket.onmessage = (event) => {
      const message = JSON.parse(String(event.data));
      const waiting = this.waiting.get(message.id);
      if (!waiting) return;
      this.waiting.delete(message.id);
      if (message.error) waiting.reject(new Error(`${waiting.method}: ${message.error.message}`));
      else waiting.resolve(message.result);
    };
    socket.onclose = () => {
      this.closed = true;
      for (const w of this.waiting.values())
        w.reject(new Error("VS Code closed its DevTools port."));
      this.waiting.clear();
    };
  }

  /** One command; a session's when `sessionId` is given. */
  send(method, params = {}, sessionId, ms = 30_000) {
    if (this.closed) return Promise.reject(new Error("VS Code closed its DevTools port."));
    const id = this.next++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(new Error(`${method} did not answer within ${ms / 1000} s.`));
      }, ms);
      const settle = (fn) => (value) => {
        clearTimeout(timer);
        fn(value);
      };
      this.waiting.set(id, { method, resolve: settle(resolve), reject: settle(reject) });
      this.socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }

  async targets() {
    return (await this.send("Target.getTargets")).targetInfos;
  }

  /** Attaches to a target; resolves its session ID. */
  async attach(targetId) {
    return (await this.send("Target.attachToTarget", { targetId, flatten: true })).sessionId;
  }

  /** The value of an expression in a session's page; a promise is awaited. */
  async evaluate(sessionId, expression, ms = 30_000) {
    const out = await this.send(
      "Runtime.evaluate",
      { expression, returnByValue: true, awaitPromise: true },
      sessionId,
      ms,
    );
    if (out.exceptionDetails)
      throw new Error(
        out.exceptionDetails.exception?.description ?? out.exceptionDetails.text ?? "It threw.",
      );
    return out.result.value;
  }

  close() {
    this.socket.close();
  }
}

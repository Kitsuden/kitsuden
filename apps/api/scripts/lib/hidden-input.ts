/**
 * A password typed at the terminal, with nothing echoed.
 *
 * readline cannot do it: hiding its output by overriding `_writeToOutput` lets the line refresh
 * through (Backspace, the arrow keys and Ctrl+U rewrite "prompt + the line so far", which starts with
 * the prompt), and newer readline builds do not call that method at all. So the terminal goes into
 * raw mode and the keys are read here; `typeKeys` is the pure part, tested on its own.
 */
import { stdin, stdout } from "node:process";

export type Typed = { value: string; state: "typing" | "done" | "cancelled" };

/** Applies one chunk of raw keyboard input to what has been typed so far. */
export function typeKeys(value: string, chunk: string): Typed {
  const chars = Array.from(value);
  for (const ch of Array.from(chunk)) {
    if (ch === "\r" || ch === "\n" || ch === "\u0004")
      return { value: chars.join(""), state: "done" };
    if (ch === "\u0003") return { value: "", state: "cancelled" };
    if (ch === "\u007f" || ch === "\b") {
      chars.pop();
      continue;
    }
    if (ch === "\u0015") {
      chars.length = 0; // Ctrl+U: clear the line
      continue;
    }
    // An escape sequence (an arrow key, a function key) arrives as one chunk: drop the rest of it.
    if (ch === "\u001b") break;
    if (ch < " ") continue;
    chars.push(ch);
  }
  return { value: chars.join(""), state: "typing" };
}

/** Asks `question` and reads a line without echoing it. Ctrl+C ends the process with 130. */
export function askHidden(question: string): Promise<string> {
  return new Promise((done) => {
    stdout.write(question);
    let value = "";
    const finish = () => {
      stdin.off("data", onData);
      stdin.setRawMode(false);
      stdin.pause();
      stdout.write("\n");
    };
    const onData = (chunk: Buffer | string) => {
      const typed = typeKeys(value, chunk.toString());
      value = typed.value;
      if (typed.state === "cancelled") {
        finish();
        process.exit(130);
      }
      if (typed.state === "done") {
        finish();
        done(value);
      }
    };
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on("data", onData);
  });
}

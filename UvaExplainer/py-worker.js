// 在 Web Worker 中載入 Pyodide，執行使用者程式並回傳標準輸出與錯誤訊息
import { loadPyodide } from "https://cdn.jsdelivr.net/pyodide/v314.0.8/full/pyodide.mjs";

const ready = loadPyodide();
ready.then(
  () => postMessage({ type: "ready" }),
  (e) => postMessage({ type: "fail", error: String(e) })
);

// 以 StringIO 取代 stdin 與 stdout，input() 讀完資料後會丟出 EOFError
const RUNNER = `
import sys, io, traceback
_o = io.StringIO()
_old = (sys.stdin, sys.stdout)
sys.stdin = io.StringIO(__inp)
sys.stdout = _o
_e = ""
try:
    exec(compile(__src, "main.py", "exec"), {"__name__": "__main__"})
except SystemExit:
    pass
except BaseException as ex:
    _e = "".join(traceback.format_exception(type(ex), ex, ex.__traceback__.tb_next))
finally:
    sys.stdin, sys.stdout = _old
[_o.getvalue(), _e]
`;

self.onmessage = async (e) => {
  const { id, code, stdin } = e.data;
  let py;
  try {
    py = await ready;
  } catch (err) {
    postMessage({ type: "result", id, out: "", err: "Python 執行環境載入失敗：" + err });
    return;
  }
  postMessage({ type: "start", id });
  const ns = py.globals.get("dict")();
  ns.set("__src", code);
  ns.set("__inp", stdin);
  try {
    const r = py.runPython(RUNNER, { globals: ns });
    const [out, err] = r.toJs();
    r.destroy();
    postMessage({ type: "result", id, out, err });
  } catch (ex) {
    postMessage({ type: "result", id, out: "", err: String((ex && ex.message) || ex) });
  } finally {
    ns.destroy();
  }
};

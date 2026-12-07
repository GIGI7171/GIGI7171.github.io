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

// 逐步執行：以 sys.settrace 在每一行執行前記錄有變動的變數、stdin 讀取位置與 stdout 長度，回傳 JSON 字串
const TRACER = "import sys, io, json, traceback\n_o = io.StringIO()\n_i = io.StringIO(__inp)\n_old = (sys.stdin, sys.stdout)\n_g = {\"__name__\": \"__main__\"}\n_steps = []\n_MAX = __max\n_HIDE = (\"module\", \"function\", \"builtin_function_or_method\", \"type\", \"method\")\n\n\nclass _Stop(BaseException):\n    pass\n\n\ndef _enc(v, d=0):\n    t = type(v).__name__\n    if isinstance(v, (list, tuple, set, frozenset)) and d < 2:\n        xs = sorted(v, key=repr) if isinstance(v, (set, frozenset)) else list(v)\n        return {\"t\": t, \"n\": len(xs), \"a\": [_enc(x, d + 1) for x in xs[:40]]}\n    if isinstance(v, dict) and d < 2:\n        return {\"t\": t, \"n\": len(v), \"a\": [[_enc(k, 2), _enc(x, d + 1)] for k, x in list(v.items())[:40]]}\n    r = repr(v)\n    return {\"t\": t, \"v\": r if len(r) <= 80 else r[:77] + \"...\"}\n\n\n_prev = {}\n\n\ndef _snap(line):\n    # 只記錄和上一步不同的變數，前端再依序累加還原完整狀態\n    ch, now = [], {}\n    for k, v in list(_g.items()):\n        if k.startswith(\"__\") or type(v).__name__ in _HIDE:\n            continue\n        e = json.dumps(_enc(v), ensure_ascii=False, separators=(\",\", \":\"))\n        now[k] = e\n        if _prev.get(k) != e:\n            ch.append([k, e])\n    gone = [k for k in _prev if k not in now]\n    _prev.clear()\n    _prev.update(now)\n    st = {\"l\": line, \"o\": _o.tell(), \"i\": _i.tell()}\n    if ch:\n        st[\"c\"] = ch\n    if gone:\n        st[\"d\"] = gone\n    _steps.append(st)\n\n\ndef _tr(frame, ev, arg):\n    if frame.f_code.co_filename != \"main.py\":\n        return None\n    if ev == \"line\" and frame.f_globals is _g:\n        if len(_steps) >= _MAX:\n            raise _Stop()\n        _snap(frame.f_lineno)\n    return _tr\n\n\n_err = \"\"\n_trunc = False\nsys.stdin, sys.stdout = _i, _o\nsys.settrace(_tr)\ntry:\n    exec(compile(__src, \"main.py\", \"exec\"), _g)\nexcept SystemExit:\n    pass\nexcept _Stop:\n    _trunc = True\nexcept BaseException as ex:\n    _err = \"\".join(traceback.format_exception_only(type(ex), ex)).strip()\nfinally:\n    sys.settrace(None)\n    sys.stdin, sys.stdout = _old\n_snap(0)\njson.dumps({\"steps\": _steps, \"out\": _o.getvalue(), \"err\": _err, \"trunc\": _trunc}, ensure_ascii=False, separators=(\",\", \":\"))\n";

self.onmessage = async (e) => {
  const { id, code, stdin, trace } = e.data;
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
  ns.set("__max", 2000);
  try {
    if (trace) {
      postMessage({ type: "result", id, trace: py.runPython(TRACER, { globals: ns }) });
      return;
    }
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

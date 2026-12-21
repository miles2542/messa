# Theme tools

Small Python tools for inspecting screenshots and wrapping built themes into probe files.

| File | What it does | Needs |
|---|---|---|
| `pixels.py` | colours at points, or the most common colours in a box, of a PNG screenshot | Python 3 only |
| `apply.py` | wraps a built theme (plus an optional measuring script) into a probe file | Python 3 only |

Examples from the repo's root (on Windows, `python3` may be `py` or `python`):

```sh
python3 themes/tools/pixels.py themes/<app>/spec/ref/light.png --scale 2 --box 0,0,64,600   # the rail's colour
python3 themes/whatsapp/build.py wa.css && python3 themes/tools/apply.py wa.css apply.js --dark
node tests/app/run-probe.mjs --probe apply.js --window-size 880x600 --snapshot wa-dark.png --redact
```

Probes run via `tests/app/run-probe.mjs` against the live account through `probe-queue/` and must follow the read-only safeguards in `AGENTS.md`.

# mandelblood

A deep-zoom Mandelbrot explorer. The maths is written in [Blood](https://github.com/anomalyco/blood) and compiled to a 19 KB WebAssembly module.

**Live: https://mandelblood.aufb.de**

- `fixed.blood`: arbitrary-precision fixed-point numbers
- `lib.blood`: reference orbit and SIMD perturbation tile renderer
- `exports.blood`: the functions JavaScript calls
- `web/`: worker pool, frame scheduling and WebGL colouring
- `video/`: source of the explainer video; `node video/render.mjs` rebuilds it with Chrome and ffmpeg

Keys: `space` autopilot, `enter` fly mode (zooms towards the mouse, click pauses and resumes, arrows or dragging move the view, `s`/`f` slower and faster, `i`/`o` zoom in and out, `esc` stops), `1`-`4` places, `p` palette, `u` hide panels, `h` home, `?` explainer video. Scroll, drag or pinch to explore.

```sh
blood test
./build.sh                                # writes web/mandel.wasm, needs wasm-ld
python3 -m http.server 8123 -d web        # run locally
wrangler deploy                           # publish
```

Thanks to [blood-lang.org](https://blood-lang.org).

# The canvas and the timeline: the reference

What the canvas of Lite and the timeline of Pro look like. The person who owns the product gave this
on 2026-12-29. `docs/canvas-timeline.md` says what the two screens show in the app and where each
value comes from; these files say how they look.

| File              | What                                                                                                        |
| ----------------- | ----------------------------------------------------------------------------------------------------------- |
| `demo/index.html` | A page that can be clicked through. It has no build                                                         |
| `SPEC.md`         | The screens in words, in Korean, with every measure                                                         |
| `copy.csv`        | Every text of the screens, in Korean and in English                                                         |
| `shots/`          | A picture of each scene, twice 1440 x 900: `lite-now.png`, and `-dark` or `-light` for the other brightness |
| `README.ko.md`    | The note that came with the files                                                                           |

## Opening the demo

```sh
cd docs/design/canvas-timeline/demo
python3 -m http.server 8000
```

`http://localhost:8000/#lite-now` opens one scene. `SPEC.md` chapter 3 lists the scenes:
`#lite-<scene>` and `#pro-<scene>`. The demo takes its fonts from the network; the app has them in
`ui/base/fonts/`.

## Reading order

1. Click through the scenes of the demo.
2. `SPEC.md` chapters 0 to 5: the words, the rules that never change, the states and how they are
   worked out.
3. The chapter of the screen: 7 for Lite, 8 for Pro, 9 for the requests.
4. Chapter 17 for the measures of a scene, chapter 19 for what to check at the end.

Where `SPEC.md` and the demo differ, the demo is right. The files are kept as they came: a change
of a screen is made in the app and written down in `docs/canvas-timeline.md`.

## Licenses

The demo carries Preact (MIT) and htm (Apache-2.0) in `demo/js/vendor-htm-preact.js`. Its icons are
Lucide (ISC), its marks of the agents LobeHub Icons (MIT). `THIRD-PARTY-NOTICES.txt` has their
licenses.

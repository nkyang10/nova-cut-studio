# NovaCut Studio — kawaii UI artwork manifest

All artwork in this folder was generated locally with **ComfyUI** (Z-Image-Turbo, 8 steps, cfg 1,
BiRefNet background removal) on the workstation server at `http://192.168.1.162:8188`, then reviewed
and (for the pattern only) colour-normalized with Pillow. It is original artwork produced for this
project — no stock or third-party imagery is used.

Palette family: cream `#FFF7FB`, white, blush `#FF8FC7 / #FFB3D9 / #FFE1EF`, lavender `#CDB4FF / #E9DDFF`,
mint `#9FE8D2`, sky `#A9D4FF`, butter `#FFE9A8`, ink `#4A3B52`, muted `#8A7B93`.

Reproduce everything with:

```powershell
node tools/comfy-gen.mjs --spec tools/comfy-assets.json
```

`tools/comfy-assets.json` holds the exact prompt, seed, size and post-processing flags for every asset.

## Assets

| File | Pixels | Seed | Subject | Used for |
| --- | --- | --- | --- | --- |
| `mascot-hero.png` | 700×969 | 771001 | chibi creator girl with pastel pink wavy hair, mint hoodie, lavender skirt, phone + tripod, hearts and sparkles | Start screen hero art |
| `mascot-wave.png` | 640×788 | 771042 | same mascot waving hello, cheerful open smile | Welcome-back card, help panel |
| `mascot-tip.png` | 360×360 | 771008 | mascot bust with a finger on her chin and a butter-yellow lightbulb | Tip cards and coach marks |
| `empty-media.png` | 560×560 | 771003 | pastel pink camera with a heart lens, curling film strip | Media library empty state |
| `empty-timeline.png` | 520×433 | 771014 | lavender clapperboard with a blush ribbon bow and craft scissors | Timeline empty state |
| `celebrate.png` | 520×520 | 771031 | mascot cheering with confetti and butter-yellow stars | Export-success modal |
| `pattern-sparkle.png` | 512×512 | 771026 | seamless tile of tiny hearts, stars, bows and dots on `#FFF7FB` | Tiling page background (low opacity) |
| `icon-app.png` | 1024×1024 | 771007 | rounded-square app icon: pink→lavender gradient, heart-lens camera, bow | Window/app icon |

The full prompts live in `tools/comfy-assets.json` next to each seed.

## Transparency

`mascot-hero`, `mascot-wave`, `mascot-tip`, `empty-media`, `empty-timeline` and `celebrate` are RGBA
PNGs cut out with BiRefNet (`cutout: true` + `invertAlpha: true`). Each subject is clear of the frame
edges, roughly 45–50 % of pixels are fully transparent (alpha < 20) and about a third fully opaque
(alpha > 200). `pattern-sparkle` and `icon-app` are intentionally opaque RGB.

## Notes

- `pattern-sparkle.png` is the only post-processed asset: the raw generation had a warm cream paper
  tone, so the paper was normalized to the palette cream `#FFF7FB` with a soft mask that leaves the
  motifs untouched.
- The mascots share one design: pastel-pink wavy hair, mint hoodie, lavender pleated skirt, white
  sneakers, thick dark-plum sticker outlines, blush cheeks, pink hearts and four-point sparkles.
- `empty-media.png` is the weakest asset of the set (the film strip can read as a strap at small
  sizes); the UI shows it at 140 px with the caption text beside it so the camera stays legible.
- The mascot's eye colour drifts slightly between generations — acceptable at UI sizes, but keep the
  `mascot-hero` / `mascot-wave` pair away from each other on the same screen.

## Fonts

`fonts/` ships three SIL Open Font License families (license texts included):

| File | Family | Used for |
| --- | --- | --- |
| `Fredoka.ttf` | Fredoka (rounded, variable) | headings, buttons, burned-in titles/captions |
| `Nunito.ttf` | Nunito | body copy, badges, small labels |
| `Sniglet-ExtraBold.ttf` | Sniglet | logo wordmark and sticker badges |

FFmpeg cannot read files inside `app.asar`, so the main process copies these three files into
`userData/fonts` on first use and every filter graph points at that plain directory. The headless CLI
resolves them from `renderer/assets/fonts` (or `cli/assets/fonts` in the packaged build).

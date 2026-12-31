# Werft brand assets

![Werft shipwright](banners/werft-readme-banner-1200x400.png)

Werft's mascot is a cheerful shipwright otter with a cream work cap, blue denim overalls and a natural wooden boat. The sky, clouds and shipyard represent a place where agents are built and launched.

## Assets

| Directory | Contents |
| --- | --- |
| `icons/` | Flat, bumpy and glossy icons (128, 256, 512, 1024 px). |
| `avatar/` | Round repository avatars in four sizes. |
| `favicon/` | Face crop (16, 32, 180 px), served by the console as is. It and the docs site use 16 and 32 for the tab and 180 as the apple-touch-icon. |
| `werft-face-512.png` | The same face crop. The API sends it to Slack as the icon of the workspace's own app. |
| `assistant-512.png` | The assistant's face, an orange lifebuoy. The API sends it to Slack as the icon of the assistant's app. |
| `mascot/` | Full-body mascot. |
| `banners/` | 1200 × 400 README banner, scene and editable SVG. |
| `wordmark/` | Transparent wordmark PNG and editable SVG. |
| `slack/128/` | 20 transparent Slack-ready PNGs; use the filename stem as the emoji name. |
| `slack/512/` | Larger emoji illustrations for other uses. |
| `styles/heads/` | Line, duotone, flat, bumpy and glossy head variants in four sizes. |

The docs site's own smaller copies of `werft-face-512.png` and the mascot are in [`apps/docs/src/images`](../../apps/docs/src/images), and that of the README banner is in [`apps/docs/public`](../../apps/docs/public). Make them again when one of these changes.

`apps/docs/public` also has `werft-face-512.png` as it is here: Slack fetches it from the docs site as the picture of Werft's own notices. Keep `werft-notice-512.png` beside it, which installations up to v0.7.0 and the notices they posted still point at.

## Design guidelines

- Keep the cream cap with gold button, blue denim workwear, cinnamon fur and ivory muzzle.
- Use closed curved smiling eyes, with no pupils, for the core expression.
- Prefer sky blue, white clouds and warm natural timber; use crisp illustration coloring rather than heavy 3D shading or fuzzy textures.
- Prefer the flat icon for small UI surfaces and the sky-and-shipyard banner for documentation. Use the line variant on light backgrounds.
- Maintain aspect ratio and transparent padding. Do not stretch images.
- The SVG wordmarks contain editable text with embedded Open Sans; the banner scene is embedded raster artwork, not a fully vector illustration.

See [design.json](design.json) for the core design specification. Individual illustrated poses can have slight variations.

## License

The repository's existing [LICENSE](../../LICENSE) applies to these assets under the repository's current license policy. The embedded Open Sans font is covered by [its accompanying license](Open-Sans-license.txt). No new asset license is introduced here.

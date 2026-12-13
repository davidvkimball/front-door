# Credits

Open-source pieces used in Front Door, with their licenses.

| What | Where it is used | Source | License |
|---|---|---|---|
| Motion 15 (`animate` from `motion/mini`, `spring`, `stagger`), bundled to `src/assets/motion.min.js`, about 6 KB gzipped | The scorecard's entrance: the shop name and each answer are lettered onto the glass, the score sign swings to rest on its nail on a spring, the kick plate settles last. On the web page: each agent step settles into the trail, and Knock raps the glass. Inlined in saved scorecards so they stay one file; served at `/motion.js` on the web page. | https://motion.dev (https://github.com/motiondivision/motion) | MIT, Copyright (c) 2024 Motion B.V. |
| Animated List pattern from Magic UI, adapted (vanilla JS on Motion, no React, no scale, chronological order) | The agent trail: steps arriving together settle in a short stagger | https://magicui.design/docs/components/animated-list (https://github.com/magicuidesign/magicui) | MIT, Copyright (c) 2023 Dillion Verma |
| Archivo (variable weight and width), self-hosted as `src/assets/archivo.woff2` | The only typeface | https://fonts.google.com/specimen/Archivo (https://github.com/Omnibus-Type/Archivo) | SIL Open Font License 1.1 |
| Lucide icons, inlined as SVG | Every icon on the page and the scorecard | https://lucide.dev (https://github.com/lucide-icons/lucide) | ISC |

Every animation respects `prefers-reduced-motion: reduce`: with it on, the finished scorecard and the full trail show from the first paint, and the glass does not move.

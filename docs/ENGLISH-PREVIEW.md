# AKS English preview

The independent `en-preview` branch started from `main` at `2e259ff06075d8da9df6ab654881ca769edb1314`. Phase two extends the first preview at `fb405e9`.

## Publishing a preview

Use `npm run build:staging` from the committed branch. Its Jekyll configuration sets the preview origin, disables production tracking and applies noindex. A push to `en-preview` also runs the existing GitHub build. With a clean working tree, `node scripts/deploy-staging.mjs` verifies the output and deploys to the `en-preview` branch of Cloudflare Pages project `aks-official-staging`. Check the branch, commit and origin in [the build record](https://en-preview.aks-official-staging.pages.dev/staging-build.json).

The fixed entry is [the English home page](https://en-preview.aks-official-staging.pages.dev/en/). Publishing this preview leaves `main`, `staging`, the AI beta and DNS untouched. The existing image-library workflow continues to update `staging`. Bring verified photo snapshots into the English branch separately, matching the source URLs in `_colors` before copying the manifests and referenced WebPs.

## Editing the site

- `/en/`, `/en/products/`, `/en/products/color-ppf/`, `/en/colors/` and `/en/about/` use the shared site layout. Apply `aks-brand-type` to AKS lettering and product models. Body text uses Montserrat.
- The GL-75, GL-75PRO, MA-75 and SR-75 pages live under `en/products/tpu-*/`. Their front matter supplies model information, photos and feature keys to `_layouts/en-film.html` and `_data/en_film_features.yml`. Specifications follow the corresponding Chinese pages. Regional warranties, dealer coverage and public AI generation are outside this preview.
- Each English page sets `lang: en`, a title and a description. Edit navigation in `_data/locales.yml`. Add existing static page pairs to `_data/translations.yml` for reciprocal language links and hreflang. Leave unpaired regional pages out.
- `_plugins/english_colors.rb` builds `/en/colors/<code>/` from each published, visible `_colors` document with an English name. The generator gives both pages a matching language link and passes the original document to `_layouts/color-single.html`. Add new colors to the original collection only. The catalog and home gallery use those generated links.
- Both catalogs share `_includes/color-catalog.html`, the vehicle photo manifest and `_data/color_ui.yml`. Verified vehicle photos come first in the original order. Cards load in groups of 16 and request the vehicle image on switching.
- English artwork lives in `assets/en-color-cards/aks_colorppf_GTPU-XXXX.webp`. Replace or add a square WebP with the exact code, then run `npm run build:staging`. This generates the English manifest and 320, 640 and 960 px WebPs before Jekyll runs. Commit only the original artwork. For direct Jekyll builds, first run `node scripts/en-color-thumbnails.mjs`.
- Detail pages and the lightbox use the submitted English originals. Of the 399 colors, 397 have English artwork. GTPU-0472 and GTPU-0481 retain the unavailable notice. Chinese artwork and AI references are maintained independently.

## Before any future production release

The preview builds with the repository's Jekyll plugins enabled. Jekyll safe mode skips this custom generator. A future release needs a build that runs the generator and publishes the resulting static pages, or an equivalent pre-generation step. Production publishing remains a separate decision.

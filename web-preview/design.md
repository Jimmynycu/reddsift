# Community Relay design direction

Last updated: 2026-07-14

## Goal

Community Relay should feel immediately familiar to a Reddit user without
looking like a clone, an official Reddit product, or a generic AI dashboard.
The interface should borrow broad product patterns—compact community lists,
plain cards, pill actions, neutral surfaces, and one warm accent—while keeping
Community Relay's own name, monogram, voice, layout, and color values.

This document is a product-design guide, not legal advice.

## Reference research

- Reddit's 2023 brand evolution describes a conversation-first visual language,
  high-readability typography, OrangeRed as a signature, and additional lively
  colors: <https://redditinc.com/news/evolving-the-reddit-brand-a-more-accessible-bespoke-typography-new-conversation-bubbles-and-colors-and-a-new-snoo-logo-now-with-opposable-thumbs>
- Reddit's trademark policy says its marks and brand assets require permission,
  must follow its brand rules, and must not imply affiliation or endorsement:
  <https://redditinc.com/policies/trademark-use-policy>
- Current product structure was reviewed on Reddit's public home and popular
  community surfaces: <https://www.reddit.com/> and
  <https://www.reddit.com/r/popular/>.

## Design principles

1. **One obvious next action.** Each page has one primary task and one warm
   primary button. Advanced material is collapsed.
2. **Community language, not infrastructure language.** Say “Communities,”
   “What to keep,” and “Connect Reddit,” not “sources,” “survival evaluator,”
   or “control plane.”
3. **Three places only.** Navigation is Home, Communities, and Filters. Recent
   activity appears on Home; setup opens as a short guided flow instead of
   owning a permanent navigation item.
4. **Plain Reddit-adjacent surfaces.** Use a light canvas, white content cards,
   thin gray borders, compact rows, pill buttons, and almost no shadow.
5. **Safe status is visible but quiet.** “Preview only” and “Not connected” are
   persistent text labels, not large warning banners.
6. **Progressive disclosure.** Normal users see three setup steps. Developer
   approval, callback, client ID, and testing details live in one collapsed
   “Advanced owner setup” section.

## Visual tokens

These values are intentionally not Reddit's exact brand palette.

| Role | Value | Use |
| --- | --- | --- |
| Canvas | `#F6F7F6` | Overall page background |
| Surface | `#FFFFFF` | Header, navigation, cards |
| Surface hover | `#F0F2F1` | Hover and selected neutral rows |
| Border | `#D9DEDB` | Cards and dividers |
| Main text | `#1C1F1D` | Headlines and body text |
| Muted text | `#5E6762` | Help and metadata |
| Relay copper | `#B6533C` | Primary action and active state |
| Relay copper hover | `#9F4633` | Primary hover |
| Relay copper soft | `#F8EAE6` | Selected navigation and notices |
| Link blue | `#2C6ECB` | Focus and informational actions |
| Success | `#176B5B` | Saved and ready states |
| Warning | `#916100` | Preview-only and needs-attention states |
| Danger | `#B3261E` | Destructive or stop actions only |

Do not use gradients, glass effects, glowing borders, oversized dashboard
metrics, or heavy drop shadows. They read as generic generated software rather
than a community utility.

## Typography

- Use the operating-system UI stack: `-apple-system`, `BlinkMacSystemFont`,
  `Segoe UI`, Arial, sans-serif.
- Do not bundle or imitate Reddit Display, Reddit Sans, or Reddit's wordmark.
- Page title: 28px / 700.
- Section title: 18px / 700.
- Body: 14px / 400 with 1.45 line height.
- Metadata: 12px / 400.
- Buttons: 14px / 650.

## Shape and spacing

- Main content width: 760–820px.
- Left navigation: 216px on wide screens; horizontal scroll on smaller screens.
- Cards: 12px radius, 1px border, no decorative shadow.
- Primary buttons: pill radius, at least 40px high.
- Inputs: 10px radius, at least 44px high.
- Base spacing unit: 4px. Prefer 8, 12, 16, 24, and 32px gaps.
- Dense lists use separators inside one card instead of many floating cards.

## Page structure

### Home

- One sentence: what the relay will do.
- One compact setup summary: destination, number of communities, filter mode.
- One primary action: Run safe preview or Start relay when connected.
- Recent activity is a short three-row list with “Show all” expansion.

### Communities

- One search field labeled “Add a community.”
- Accept `cats`, `r/cats`, and complete Reddit community URLs.
- Show an autocomplete menu after one typed character with familiar community
  names, short descriptions, and simple topic labels.
- Keyboard: Up/Down changes selection, Enter selects, Escape closes.
- Selected communities are compact rows with a quiet Remove action.

### What to keep

- Start with a three-choice post-format control:
  Any post / Photos and videos only / Skip image-only posts.
- Show the most understandable toggles first: mature, pinned, spoilers, age.
- Put title words, rate caps, and future AI description under Advanced filters.
- End with one `Save filters` button and a short sentence summarizing the result.

### Guided Reddit setup

- Open from `Finish setup` or the compact connection status, not permanent nav.
- Three plain steps: Connect Reddit, choose destination, try a safe check.
- Keep OAuth vocabulary out of the default view.
- Put API approval, callback URL, client ID, username, and ownership attestations
  under `Advanced owner setup`.
- Do not pretend a connection exists. The preview button explains that no login
  or network request will occur.

## Autocomplete behavior

- Normalize the input before validation.
- Accept `name`, `r/name`, and URLs on `reddit.com`, `www.reddit.com`,
  `old.reddit.com`, or `new.reddit.com`.
- A pasted community URL may include a trailing slash, query, fragment, or
  deeper post path; extract the community segment only.
- The localhost preview uses a clearly local curated catalog. Production should
  replace it with a Reddit-approved backend lookup and keep the same UI
  contract.

## Legal-distinction guardrails

- Never use Snoo, Reddit's alien-head silhouette, Reddit's wordmark, exact logo,
  proprietary illustration, proprietary icon set, or copied screenshots.
- Never name the product, domain, package, or account with a confusingly similar
  Reddit mark.
- Never say or visually imply “official,” “approved by Reddit,” or “Reddit
  partner” without written authorization.
- Do not reproduce Reddit's interface pixel-for-pixel. Keep Community Relay's
  three-page task flow, CR monogram, Relay copper value, copy, and component proportions
  distinct.
- Use the word “Reddit” only to factually describe the service being connected,
  subject to the applicable platform and trademark rules.
- Keep this disclosure visible in the product: “Community Relay is an
  independent tool and is not affiliated with or endorsed by Reddit.”

## Definition of done

- A first-time user can add `r/cats` without reading instructions.
- Typing `c` opens useful community suggestions.
- A first-time user can choose media-only or skip-image-only in one click.
- Setup is understandable without expanding the advanced owner section.
- No screen contains more than one Relay copper primary action.
- No Reddit trademarks or brand assets are embedded in the product.

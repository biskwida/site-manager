# Brand profile from the café's Instagram: design

Date: 15 October 2026. Branch `build/brand`. Prototype and evidence: `docs/research/2026-10-15-brand-reels.md` in the hackathon repo (Coffique's @coffiquebg analysed by hand, reels rendered in its colours).

## What the owner asked for

Approved by the owner on 15 October 2026, in their words:

1. **Reading the feed:** when a café connects Instagram, Claudia reads its latest posts and captions through the connection the setup wizard already uses.
2. **Analysing:** measuring the colours costs nothing. One AI look at the photos reads the style, and one pass reads the caption voice.
3. **Confirming:** the owner gets a short summary in chat, like "Your feed is warm greige and espresso with a serif logo. Use this?", with ✅ or ✏️.
4. **Using it:** Claudia saves the result and uses it for every picture, reel and caption, refreshing it monthly. Added the same day: it applies when creating posts and stories.

The owner's rules from the same day still apply to everything the profile touches: at most two colours per reel or picture, no reel ending on black, one language per post, and only general lines or facts from the menu (no "today only", "fresh today" or other claims nobody confirmed).

**Success looks like:** a café connects Instagram; within a few minutes the owner gets one message with a colour card and a two-line summary; after ✅, the next picture Claudia makes uses the café's own colours and type, and the next caption sounds like the café's own captions. Nothing changes until the owner approves.

**Assumptions (not said by the owner; correct me in review):**
- Only the owner gets the summary, on the chat they used last.
- The monthly check asks again only when the feed's look has really changed.
- The website's own colours (the theme) stay as they are; the profile is for Instagram content only.
- Captions may reuse up to three of the café's usual hashtags.

## Scope

**In:** reading the connected account's latest posts and profile picture; colour measurement; one Claude call for style and caption voice; a colour card picture and the ✅ / ✏️ / ❌ proposal; storing the approved profile; using it in make_visual pictures and in caption writing; the monthly refresh; an owner command to analyse again; an owner command to adjust the profile.

**Out (later):** the reel feature itself (the product has no reels yet; the profile already stores what the reel template needs); changing the website theme from the profile; reading Facebook; looking at other cafés.

## Approaches considered

1. **Colours measured in code, one Claude call for style and voice (chosen).** The colour codes come from pixels, so they are exact and repeatable; the model only describes what code cannot (type style, mood, caption voice) and writes the owner's summary. One call a month per café, about 12 small images.
2. **Everything from one Claude call.** Simpler, but models are unreliable at exact colour codes and the result changes between runs.
3. **Colours only, no AI.** Free, but no type style and no caption voice, which the owner asked for.

## How it works

### 1. Reading (src/brand/read.ts)

- Uses the stored Instagram destination (the posting connection, `instagram_business_basic` is already in its scopes). No new permission.
- Reads the 12 latest media items: images, the first image of carousels, and the cover (`thumbnail_url`) of videos and reels, since most café posts are reels. Up to 24 latest captions.
- Reads `profile_picture_url` (usually the logo).
- Downloads only from Instagram's CDN hosts (the existing `isInstagramCdnUrl` check and `downloadImage`), shrinks each image with sharp to 512 px for the model and 48×64 px for colour maths. Nothing is stored; images live only in memory for the run.
- Fewer than 6 usable posts: stop, store nothing ("not enough posts yet").

### 2. Colours (src/brand/colours.ts, pure)

- K-means (fixed seed, so results repeat) on the 12 small images, then merged into up to 6 feed colours with their share of pixels. The logo gets its own 3-colour k-means.
- **Main colour:** the logo's main colour when it is a real colour (not near-white, not near-black); otherwise the most common feed colour with lightness 0.55–0.85.
- **Accent (the closing card of a reel, the second colour of a picture):** the most common feed colour with lightness 0.45–0.8 that differs clearly from the main colour (ΔE above 15), preferring warm tones; otherwise a deeper shade of the main colour. Never near-black: the owner does not want reels to end on black (15 October 2026).
- Both are checked for contrast; text colour on each is picked by luminance, as the picture palette already does.
- Also records brightness and warmth of the feed for the summary.

### 3. Style and voice (src/brand/describe.ts)

- One Claude call (agent model from config, effort "medium"), the pattern `wizard/extract.ts` already uses: the images as base64 blocks, the captions as text, one tool `describe_brand` with a strict schema.
- Output: the lettering style of the logo and posts (for example "high-contrast fashion serif", "bold rounded sans", "handwritten") and the closest font from our list (below), mood (one line, BG and EN), what the feed shows (up to 5 subjects), caption voice (tone line BG and EN, up to 6 typical emojis, up to 5 usual hashtags, languages used), and the owner's summary (one or two lines, BG and EN).
- The prompt tells the model the owner's rules: describe, don't invent facts; the summary may not promise anything.
- Refusal or error: no profile; try again after 24 hours. Captions and images are never logged.

### 3b. Lettering and logo (owner asked 15 October 2026: "can it also copy the style of the text, like Coffique's font")

- **Fonts:** Claudia cannot copy a café's exact font: it cannot identify the font file from pictures, and the café's font is usually licensed. It picks the closest style from a curated list of open-licence Google Fonts. Bulgarian needs Cyrillic, so the list keeps only fonts with Latin and Cyrillic: high-contrast serifs (Noto Serif Display, Prata, Playfair Display, Cormorant Garamond), classic serif (Lora), clean sans (Golos Text, Montserrat, Manrope, Nunito, Rubik), condensed (Oswald), handwritten (Caveat, Bad Script, Marck Script, Lobster). Fonts without Cyrillic (Bodoni Moda, DM Serif Display, Abril Fatface, Bebas Neue) are allowed only for a café that posts in English only.
- **Where:** the matched font goes on the headlines only (the dish name, the closing line); small text (badge, price pill, captions on chips) stays in a plain bold sans, because thin display fonts are hard to read small on a phone. Tested on Coffique: the logo-style font everywhere made the price and captions too thin.
- **Logo:** the real logo beats any font. Sources in order: the logo already on the café's site (Claudia sites have a logo image), a file the owner sends once in chat ("this is our logo"), and last the Instagram profile picture, which is small (Coffique's is 150×150 on the public page), cropped to a circle and blurry when large, so it is used only small. Claudia cuts the logo onto a transparent background (dark letters on a plain background separate cleanly) and shows it on the closing card of a reel and as the venue mark on pictures.
- **Coffique, measured:** the closest font to its logo is Noto Serif Display (thin hairlines, narrow letters; also Cyrillic); its site's logo file (1080×1080) gives a clean wordmark with the bean in the O.

### 4. The profile (domain type, stored on the venue)

```ts
interface BrandProfile {
  analyzed_at: string;            // ISO
  source: { username: string | null; posts: number };
  colours: { main: string; accent: string; feed: string[]; logo: string | null }; // lower-case #rrggbb
  fonts: { display: FontKey; text: FontKey }; // display = headlines; text stays a plain, legible sans
  logo_media_id: string | null;   // the café's logo as a transparent PNG, when we have a good one
  mood_bg: string; mood_en: string;
  subjects: string[];
  voice: { tone_bg: string; tone_en: string; emojis: string[]; hashtags: string[]; languages: Lang[] };
  summary_bg: string; summary_en: string;
}
```

- New nullable `jsonb` column `venues.brand` (migration `supabase/migrations/2026-10-15-brand.sql`), in `Venue`, `VenuePatch`, both stores and the store contract tests. Server-only: never in the public feed.

### 5. Confirming (a normal proposal)

- A new change op `set_brand` (entity `venue`, the whole profile in `after`, the old one in `before`, so undo works like `set_theme`). Source `"auto"`, so it does not count toward the café's monthly change limit.
- The message: first a **colour card** (1080×1080: the two colours as large blocks, the café's logo or name in the chosen display font, "Aa"), rendered by the existing `/api/visual` route as a new `brand_card` request so fonts and renderer stay in that one function. Then the proposal text with ✅ / ✏️ / ❌, for example: "Your feed is warm greige and espresso, with a serif logo. Use these colours and this style for your posts?"
- Sent to the owner who wrote last (`last_seen_at`). Meta channels only within their 24-hour window; otherwise the proposal waits and the agent mentions it the next time the owner writes. Unanswered proposals expire like any other.
- ✏️ then a message ("по-тъмен фон", "use our green", "без серифи") goes to a new owner-only tool `update_brand` that proposes an edited profile (main, accent, display font) with a new colour card.
- ❌ stores nothing.

### 6. When it runs

- **Right after connecting:** the Instagram callback stores the connection as today, then starts the analysis with Next's `after()` so the redirect stays fast.
- **The tick (every 5 minutes):** at most one venue per run: Instagram connected and either no profile (and no open proposal holding a `set_brand` change) or a profile older than 30 days. A rate-limit key `brand:<venue>` allows one attempt per 24 hours, so failures do not repeat every 5 minutes.
- **Monthly refresh:** if the new main or accent colour differs clearly from the stored one (CIE76 colour difference ΔE above 12, about where people start to see two different colours) or the display font changed, it is proposed again; otherwise only `analyzed_at` moves forward, with no message.
- **On request:** an owner-only tool `analyze_brand` ("анализирай инстаграма ми", "use my Instagram's colours") runs it now and proposes.

### 7. Using the profile

- **Posts and stories (owner, 15 October 2026: "the reading of the social media should apply when creating stories and posts"):** every Instagram and Facebook post and story Claudia makes follows the profile.
  - **Pictures, feed post (4:5) and story (9:16) alike:** `makeVisual` reads the venue's approved profile. When the owner named no colour, the backdrop is the profile's main colour instead of the photo's average, and the soft shape and price pill use the profile's colours (at most two). The dish name uses the profile's display font, small text stays plain, and the venue mark is the café's logo when the profile has one. An owner's colour word still wins. Without a profile nothing changes.
  - **Plain photos posted as they are** (social_post without make_visual): the photo is not recoloured; the caption follows the profile's voice.
- **Captions (posts; stories have none):** the agent's context gets a short "brand voice" block from the profile (tone, typical emojis, up to three usual hashtags). The prompt rule for captions keeps the owner's rules: one language, general lines or menu facts only.
- **Reels:** the profile holds `main`, `accent`, `fonts` and the logo, which is what the reel template takes (the demo template already does: Coffique's English reel uses its colours, the matched headline font and its real logo on the closing card); it is used when the reel feature is built.
- `get_site` shows whether a profile exists and when it was made, so the agent can answer "what colours do we use?".

## Errors and limits

| Case | What happens |
|---|---|
| Instagram not connected or token expired | Nothing; the tick skips the venue; the owner's command gets a one-line reason |
| Fewer than 6 usable posts | No profile; command answer: "Not enough posts yet" |
| Download or model failure | No profile; next try after 24 h |
| Owner never answers | The proposal expires; the monthly refresh asks again only if the look changed |
| Cost | One Claude call per café per month (about 12 images at 512 px), plus downloads |

## Testing

- `colours`: fixed images give the same palette every run; main/accent rules (logo colour used, near-white logo skipped, dark accent found, fallback shade); contrast choice.
- `read`: fake Instagram responses: images, carousels, reels covers, non-CDN URLs refused, fewer than 6 posts.
- `describe`: fake Anthropic client: valid tool call, refusal, missing tool call, invalid schema.
- `set_brand`: plan, apply, undo; source "auto" stays outside the limit; store contract test for the column.
- Proposal flow: colour card sent, then the proposal; Meta 24-hour rule; `update_brand` and `analyze_brand` owner-only.
- Tick: one venue per run, 30-day refresh, 24-hour rate limit, "changed" versus "same" refresh.
- `makeVisual`: profile colour, display font and logo used for both the post and the story when no colour is named; owner's colour wins; no profile, no change.
- Prompt: rule numbering stays continuous; the brand voice block appears only with a profile.

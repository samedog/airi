# AIRI customizations

This tree tracks upstream [moeru-ai/airi](https://github.com/moeru-ai/airi) with a small set of
fork-specific changes. Keep custom work as commits on a branch. The patch files are review/export
artifacts, not the source of truth.

## Base and current line

- Fork remote: `origin` → `https://github.com/samedog/airi.git`
- Upstream remote: `upstream` → `https://github.com/moeru-ai/airi`
- Original custom line base: `335f6cac7` (`v0.13.1` plus three upstream commits)
- Current custom branch: `main`
- Electron: upstream `43.8.4`
- Last upstream sync: PR #4 (`samedog/sync/upstream-2026-11-16`) at `36113ac5c`
- Upstream merge target: `upstream/main` at `36113ac5c` (2026-11-16)
- Current patch baseline: `upstream/main` at `36113ac5c`
- Current patch artifact: `patches/airi-custom-upstream-main.patch`
- Fork version: the sync branch to `upstream/main` at `fb310abbc` carries upstream `0.16.2`, because the sync drops the fork version bump from the patch. Bump the fork version in its own PR after the sync merges, as PR #5 did for `0.15.5`. The Pocket Android and iOS build-number files keep the upstream values because this fork ships the Linux desktop build.

The `v0.13.1` and `v0.14.1` tags are version references only. They are not patch bases.
The previous custom tree is preserved on `custom/airi-v0.12`. Upstream is merged deliberately
on a sync branch; `main` remains the published fork branch until that sync branch is reviewed and
accepted.

## Fork highlights

- **Beat Sync:** Linux `parec`/PipeWire system-audio capture, selectable sources, onset/tempo analysis,
  BPM-driven VRM dance speed, dance energy tiers, and a recoverable hidden detector window.
- **VRM animations:** user-local `.vrma` library, multiple clips per slot, dance energy tags, idle
  rotation, preview/delete, model-scoped bindings, and ACT motion resolution.
- **VRM parts and attachments:** per-model mesh visibility, categorized radial menu, manual
  recategorization, and a global GLB/VRM attachment library with humanoid bone sockets.
- **Desktop behavior:** tray-first close, KDE/Wayland shortcut defaults, and the Linux screen-capture
  source-cache workaround.
- **Tamagotchi/Kirie parity:** the Kirie renderer mirrors Beat Sync, the VRM preview bridge, and
  model-settings runtime behavior.

## Merged upstream PRs

These fork-originated changes are now upstream. The fork consumes the upstream implementation and
does not carry a local copy.

- [#3350](https://github.com/moeru-ai/airi/pull/3350) `fix(stage-ui-three): clear stale VRM
  visemes after speech` — merged upstream at `2d7a8fa09`.
- [#3369](https://github.com/moeru-ai/airi/pull/3369) `fix(stage-ui): serialize speech playback
  groups` — merged upstream at `7b622c86d` (2026-12-22). Upstream now serializes groups with
  `new Playback(driver, { serialized: true })`, so the fork carries no local copy.

## Fork-only fixes

These fixes address fork-specific behavior and do not have an upstream PR. Do not submit them as
upstream changes without first separating the fork-only held-expression behavior.

- `b6423a3fb fix: release speech expressions when the response ends` — the fork holds VRM
  expressions for the whole spoken response. ACT expressions can arrive before `speechVoicing`
  becomes true, and `actExpressionActive` could remain set after speech. The stale expression then
  reappeared when the window regained focus. Release now follows both `speechVoicing` and
  `voice.activeTurns`, resetting the expression when either speech or the response turn ends.
  Upstream does not use held expression state and instead relies on a 3-second expression timeout,
  so this regression does not apply upstream.
- `resolve.dedupe: ['vue-router']` in `apps/stage-tamagotchi/electron.vite.config.ts` — the
  lockfile carries two `vue-router` peer variants (`esbuild@0.27.7` and `esbuild@0.28.2`), and
  `stage-ui` resolved one while the app router used the other. The renderer then bundled two
  router instances, `useRoute()` returned `undefined` in the settings page, and the settings
  window showed only its header. Upstream PR #3913 added this dedupe to `stage-web` only.

## Platform scope

This is a Linux/Wayland-focused fork, not a Linux-only source tree. The custom code remains
cross-platform unless a feature is explicitly gated below.

- **Linux-only:** Beat Sync system audio capture through `parec`, including source discovery and
  selection. The detector chooses this path only when `window.platform === 'linux'`.
- **Linux-focused, cross-platform code:** the `electron-screen-capture` source cache works around
  Linux desktop-capture failures but does not remove other platform paths.
- **KDE/Wayland-focused, cross-platform behavior:** hide-to-tray close behavior and the changed
  shortcut defaults. They are useful on KDE and Wayland, but the implementations are platform
  neutral.
- **Cross-platform:** VRM animation fallback, Aivis Speech SSML support, and the HIT/Vibe Beat Sync
  detector outside the Linux audio-capture path. The same detector and settings code runs in Stage
  Web, Stage Tamagotchi, and the Kirie renderer.

The About text should say "Linux/Wayland-focused" rather than "100% Linux only" unless the fork
actually removes the other platform builds.


## Custom changes

### Beat Sync and Linux audio

- Added Linux system-audio capture through `system-audio-capture.ts`, including source discovery
  and a selectable audio source. The Linux path uses `parec` and the selected PulseAudio/PipeWire
  monitor or input; it deliberately does not fall back to microphone or all-system capture.
- Added `audio-capture.ts`, `audio-sources.ts`, and `linux-audio.ts` under
  `packages/stage-shared/src/beat-sync/`.
- Replaced the Tempora BPM detector with a local onset/tempo analyser:
  - `BeatSyncVibe` exposes smoothed `energy` and transient `hit`.
  - Energy uses a rolling 30-second per-song p10/p90 loudness range, refreshed every 0.5s.
    The fixed `-40..-5 dBFS` range remains the cold-start and low-dynamic-range fallback;
    levels below `-55 dBFS` are treated as silence.
  - `BeatSyncTempoEstimator` autocorrelates a 6-second onset history, scores a log-normal prior
    around 120 BPM, and ignores HIT timestamps when estimating BPM.
  - Tempo octave correction doubles sub-90 readings and halves above-200 readings, leaving the
    common 90–200 dance range untouched.
  - It also exposes `bpm`, `bpmConfidence`, the last HIT delta, the HIT debug count, and the onset
    buffer span.
  - `BEAT_SYNC_HIT_THRESHOLD` and `BEAT_SYNC_HIT_COOLDOWN_MS` remain shared constants for the
    Live2D beat marker and debug HIT readout.
  - The detector emits Vibe frames at roughly 30 Hz and synthetic beat ticks for Live2D.
  - The old Tempora dependency, worklet analyser, spectrum polling API, and Beat Sync spectrum
    visualizer were removed.
- Beat Sync VRM dance speed is driven by detected BPM, not HIT density:
  - `speed = clamp(bpm / 120, 0.5, 2)`.
  - The old HIT-rate window, HIT timeout speed falloff, and 0.75 VRM trim were removed.
  - Dance clips can be tagged Calm (0.2), Medium (0.5), or Intense (0.78). Vibe energy selects the
    clip tier and the matching face expression, while ACT and speech expressions override it.
  - No Vibe for 2s resets energy and expression.
- Added the Beat Sync settings UI with persisted audio source and Vibe sensitivity.
- Added a live tempo readout to the Beat Sync settings page: BPM, confidence, last HIT interval,
  dance speed, HIT count, and onset window.
- Removed `@nekopaw/tempora` from package manifests, the workspace catalog, and the lockfile. The
  Beat Sync path no longer depends on Tempora or an AudioWorklet analyser.
- Added a recoverable hidden Beat Sync window manager:
  - `backgroundThrottling: false` keeps the 30 Hz detector timer alive.
  - The hidden window is recreated after `closed` or `render-process-gone`.
  - Toggle requests use a 10s timeout, longer than Linux capture startup.
  - The settings page has a pending-start state and ignores duplicate starts.
  - Source attempts are generation-guarded; a stale Web capture `ended` event cannot stop a newer
    graph.
- Removed obsolete Beat Sync settings keys (`settings/beat-sync/parameters` and
  `spectrum-scale`) on store initialization.
- The generic `AudioSpectrumVisualizer` remains in the component library because voice cards still
  use it; it is no longer part of the Beat Sync page.
- Upstream's devtools "send beat to character" controls are not carried, because the fork removed
  the `signalBeatSyncBeat` API with the Tempora analyser.

Reason: Beat Sync needs a Linux desktop audio path, a selectable source, and a speed signal that
follows the musical tempo without the Tempora worklet dependency. Tempora was CPU-expensive and
inaccurate on compressed music, so this local onset/tempo analyser, its `vibe` event, and the
removal of the FFT-byte accessor and spectrum polling API are fork contract. A sync must not
restore Tempora or reintroduce that API.

### VRM animation library and speech playback

- Kept the upstream `idle_loop.vrma` as the only bundled VRM animation.
- Imported animations are user-local assets. They live under
  `app.getPath('userData')/vrm-animations` and never enter the source tree or release artifacts.
- Added a Models > VRM Animations library with import, open-folder, refresh, preview, stop-preview,
  and delete actions.
- Each slot supports multiple clips instead of one ID:
  - slots are idle, dance, happy, sad, angry, think, surprised, awkward, question, and curious;
  - legacy string/array bindings are normalized on read;
  - duplicate IDs are removed, with the last valid energy tag winning;
  - selection avoids the previous clip when another choice exists;
  - idle clips rotate after at least 20 seconds, and only on completed loops.
- Dance clips can be tagged Calm, Medium, or Intense. Beat Sync Vibe energy selects the tier, and
  dance speed follows the detected BPM. Dance face expressions are relaxed, happy, or angry by tier,
  with ACT and speech expressions taking precedence.
- Bindings are model-scoped:
  - the live settings window stores them under `settings/vrm/animation-bindings`;
  - a BroadcastChannel keeps Tamagotchi and Kirie windows in sync;
  - the card stores a fallback copy;
  - card-removal and asset-removal clean every model and card reference;
  - in-flight URL reads are deduplicated, and empty live bindings fall back to the card copy.
- Added a persisted animation catalog so chat/stage windows can list motion names without an
  Electron IPC round trip.
- Imported animation names are added to the VRM system prompt as an ACT motion library. The agent
  can emit `<|ACT {"emotion":"angry","motion":"Standing Arguing"}|>` and the stage resolves the
  motion name to the local file.
- Explicit ACT `motion` requests take priority over emotion-bound body animations. The emotion still
  drives the face.
- VRMA expression and look-at tracks are removed before playback so body clips cannot fight the
  expression, blink, or eye-tracking controllers.
- `reAnchorRootPositionTrack` anchors to the normalized rest-pose hips instead of the current hips
  node, preventing dance-clip swaps from accumulating positional drift.
- `VRMModel.vue` now:
  - keeps one idle-loop listener per mixer, replacing it safely on cache reuse;
  - tracks gesture request generations so a stale `.vrma` load cannot steal a newer gesture;
  - stops a gesture before stashing a mixer;
  - restores idle loop/clamp state when a cached action is reused;
  - logs a missing animation and returns instead of throwing.
- Speech playback serialization comes from upstream (`new Playback(driver, { serialized: true })`,
  PR #3369). The fork removed its `libs/speech/serialized-playback.ts` wrapper and its test when
  the sync adopted the upstream code.
- Speech-held VRM expressions follow the active voice turn and release when the response drains.
  This prevents a stale expression from resurfacing after the window regains focus.

Reason: imported clips stay user-local, while the bundled AIRI idle animation keeps the stage usable
when no user animation is installed. The library is more useful when a slot can hold several clips
and dance intensity can select among them.

### VRM parts, radial menu, and attachments

- Added per-model mesh visibility for loaded VRM models:
  - right-click the stage or use the eye button to open the radial menu;
  - the stage stops the `contextmenu` event, so the desktop app menu does not open from the same right-click;
  - Body, Outfit, Accessories, Extras, and Attachments categories;
  - each category shows the number of available items and opens a second ring;
  - interaction raycaster colliders and spring-bone colliders are excluded;
  - visibility is stored under `settings/vrm/mesh-visibility`.
- Added manual category overrides:
  - Move mode and right-click on a part open the category picker;
  - Auto restores automatic classification;
  - overrides are stored under `settings/vrm/mesh-categories`;
  - automatic classification uses mesh and material names, including names sanitized by Three.js.
- Added a global attachment library for `.glb` and `.vrm` files:
  - files live in IndexedDB under the `airi-vrm-attachments` store;
  - files use the shared `database/storage` unstorage mount `vrm-attachments`, with raw keys
    `vrm-attachment:<id>` that remain compatible with the earlier localforage store;
  - metadata is stored under `settings/vrm/attachment-assets`;
  - per-model bindings are stored under `settings/vrm/attachment-bindings`;
  - a BroadcastChannel keeps settings and stage windows in sync.
- Added a Models > VRM > Attachments tab:
  - import and remove assets;
  - bind an asset to the active model;
  - choose a VRM humanoid bone socket;
  - edit position, Euler rotation in degrees, and uniform scale;
  - show or hide a binding;
  - hide selected mesh IDs while the attachment is visible.
- Added runtime attachment placement:
  - rigid and skinned assets are cloned with `SkeletonUtils`;
  - assets are attached to raw VRM humanoid bones;
  - source assets are cached and stale async loads are generation-guarded;
  - hidden mesh IDs are restored when the attachment is removed or hidden.
- Added an Attachments category to the radial menu for quick show/hide.

Boundaries: attachment skeletons are not retargeted to the avatar limbs, and masking uses explicit
mesh IDs rather than per-vertex bone-weight masks.

### Stage and Kirie parity

- `Stage.vue` owns the BPM-driven dance speed, dance-tier expressions, expression priority, and the
  2s Vibe watchdog. It ignores stale Vibe frames after shutdown and clamps the incoming BPM and
  energy.
- The Kirie renderer mirrors the Beat Sync renderer, VRM preview bridge, and model-settings runtime
  changes. Keep `apps/stage-tamagotchi` and `apps/stage-tamagotchi-kirie` in sync for these files.
- The shared `vrm-idle-loop-registry` keeps idle-loop listeners attached to the mixer, not to a
  component instance, so cached mixer reuse stays observable and gesture-safe.

### Tray and window close

- Upstream moved the Island menu into `controls-island/controls-island-menu.vue`.
- The menu's app-exit action invokes `electronWindowClose` instead of `electronAppQuit`, and shows
  the `controls-island.close` label.
- The existing main-window `hideOnClose()` handler then hides AIRI to the tray.

Reason: the Stage close action should close the UI, not terminate the app. Quit remains in the tray
menu.

### Shortcut defaults

- Spotlight: `Ctrl+Alt+Shift+A`.
- Push to Talk: `Ctrl+Alt+Shift+Space`.
- Added a one-time PTT migration from the old `Ctrl+Shift+Space` default.
- Updated associated browser-test expectations.

Reason: the old shortcuts collide with KDE's Deselect and common editor bindings.

### Auto-updates are disabled

- The ergosphere launcher updater is disabled in `ergo.config.ts`.
- The main-process updater service is also disabled in `src/main/index.ts`.
- Upstream's signed feed and public key could otherwise replace a custom build with upstream AIRI.
- `electron-builder` publish metadata now points at `samedog/airi`, but no signed update feed exists yet.
- To enable updates later, host a fork-owned signed feed, replace the public key, and only then turn the
  launcher updater back on.

### Screen capture

- `electron-screen-capture` keeps source objects from the latest successful source query and falls
  back to a fresh query.
- This avoids Linux desktop-capture failures when source IDs change between calls.

### Speech

- Aivis Speech is treated as an SSML-capable provider.

### Localization

- Added the Beat Sync HIT/Vibe, sensitivity, hit-window, and action strings in English.
- Removed the obsolete Tempora parameter and Beat Sync visualizer strings from the translated
  locale files. Missing new strings fall back to English.
- Removed the stale `tempora` cspell entry and updated the generated UI audit row for the Beat Sync
  settings page.

### Local settings storage

- Fork stores use upstream device settings instead of `localStorage`. The keys are
  `beat-sync.audio-source`, `beat-sync.vibe-energy-gain`, `karaoke.selected-song`,
  `karaoke.library-cache`, `karaoke.volume`, `vrm.animation-catalog`, `vrm.animation-bindings`,
  `vrm.attachment-assets`, `vrm.attachment-bindings`, `vrm.mesh-visibility`,
  `vrm.mesh-categories`, and `hearing.push-to-talk-shortcut-default-v2`.
- Each store reads its old `localStorage` key once as the initial setting value through
  `libs/settings/legacy-local-storage.ts`, so an existing installation keeps its selections,
  animation bindings, attachments, and mesh visibility.
- These settings stay on the device and never sync to the account.

## Validation for the Beat Sync update

- Full workspace typecheck: 60/60 tasks pass.
- Lint: 0 errors, 676 warnings.
- Beat Sync and VRM shared tests: 33 pass.
- Stage UI related tests: 54 pass.
- Stage UI Three animation tests: 9 pass.
- `build:unpack` passes.
- The rebuilt `app.asar` contains the HIT/Vibe, recovery, expression, and shared tier code.
- The rebuilt `app.asar` contains no Tempora, worklet analyser, spectrum polling, or removed Beat
  Sync visualizer references.
- Full `stage-shared` and `stage-ui` suites still need `jsdom` and the Playwright Chromium binary
  installed in the test environment.

## Spark long-term memory

- Spark Notify runs receive the existing long-term memory tools and persona memory index.
- The active character card is the persona, with `'default'` as the fallback.
- Memory is exposed only when long-term memory is enabled and the selected provider supports tools.
- The model decides whether to read, save, or forget a lasting fact; Spark preparation writes nothing.
- Owned entries and general entries remain separated by the existing ownership rules.
- Spark memory uses the existing IndexedDB store; no new memory schema, bridge event, or `input:text`
  routing is introduced.

## Karaoke song library

- Fork-only. There is no upstream karaoke feature.
- Song packages live under `userData/karaoke/songs/<id>/`: `manifest.json` plus the audio file it names, with optional `lyrics.lrc`, `visemes.json`, `vocal.wav`, and `instrumental.wav`. Folders copied in by hand are picked up like imported assets.
- `apps/stage-tamagotchi/src/main/services/electron/karaoke.ts` owns the library and registers the `eventa:invoke:electron:karaoke:*` channels (list, read, remove, reveal). `setupKaraoke` is registered beside `setupVrmAnimations`.
- `packages/stage-shared/src/karaoke.ts` defines the manifest and asset types, the channel contracts, manifest validation, and a WAV duration probe.
- `packages/stage-ui/src/stores/karaoke.ts` lists, reads, and removes songs and caches object URLs. `karaoke-player.ts` decodes the mix on the shared `AudioContext`, exposes its gain node for the stage, and previews playback.
- Settings → Modules → Karaoke (`/settings/modules/karaoke`) lists the library, plays and stops a song, opens the folder, and removes entries. The module list entry is registered in `use-modules-list.ts` and localized in `packages/i18n/src/locales/en/settings.yaml`.
- A package is `manifest.json` plus the files it names:

  ```json
  {
    "version": 1,
    "title": "Song",
    "audio": "mix.wav",
    "durationSec": 175.3,
    "bpm": 397.7,
    "lyrics": "lyrics.lrc",
    "visemes": "visemes.json",
    "vocal": "vocal.wav",
    "instrumental": "instrumental.wav"
  }
  ```

  Only `title` and `audio` are required. `lyrics` is enhanced LRC (`[mm:ss.xx]` lines with `<mm:ss.xx>` word tags); `visemes` is `[{ "t": 34.82, "d": 0.3, "v": "aa" }]` with `aa`/`ee`/`ih`/`oh`/`ou`; the stems are optional. `vocalOffsetMs` records how late the vocal stem starts inside the mix, so the player can start the lip-sync tap in sync. Without `durationSec`, the library reads a WAV header, so a manually copied MP3 should declare it.
- The audio is decoded with Web Audio `decodeAudioData`, so WAV, FLAC, OGG/Opus and MP3 all work; WAV is the lossless default the local renderer produces.
- No song files enter the repository or a release artifact; the app only reads `userData`.
- Stage wiring: `Stage.vue` fans `connectSpeech` out to `voice.connectSpeechNode` and the player's `connectOutput`. The mix goes to the speakers; the vocal stem (or the mix when there is no stem) feeds the lip-sync node and analyser, so the mouth follows the voice. When the manifest has `vocalOffsetMs`, the vocal tap starts that late so it stays aligned with the mix. `speechActive` combines `nowSpeaking` and `isPlaying` for the VRM prop and the Live2D lip sync. Upstream's pyoko-web Live2D lip sync reads speech through `connectSpeech`, so the fork keeps no wLipSync loop in `Stage.vue`.
- Playback belongs to the stage window. The settings window and the stage window are separate renderers with their own `AudioContext`, so only the window that mounts `Stage.vue` plays audio and drives the mouth. `Stage.vue` calls `karaokePlayer.attachStage()` on mount; `detachStage()` stops on unmount. The settings page calls `requestPlay` and `requestStop`, which post `{ type: 'play', songId }` or `{ type: 'stop' }` on the `airi-karaoke-playback-command` broadcast channel. The stage posts `airi-karaoke-playback-state` back for the progress bar and for play errors. Both channels are declared in `packages/stage-shared/src/karaoke.ts`.
- **Singing on request.** `packages/stage-ui/src/tools/karaoke.ts` adds two model-facing tools: `builtIn_singSong` (`song` required, with `"any"` as the free-choice sentinel; matched case-insensitively against the title or the folder id) and `builtIn_stopSong`. `stores/chat.ts` appends them to every chat request, next to the wake-word tool. Without a karaoke store (unit tests, headless callers) they resolve to nothing. `pickSong` is exported and unit-tested (`tools/karaoke.test.ts`).
- `composables/use-airi-runtime-prompt.ts` appends a fixed English `KARAOKE_PROMPT` telling the model to call `builtIn_singSong` instead of claiming it sings. It is deliberately outside the i18n bundle: the keys there are guarded by `te()`, so a locale missing one blanks the whole runtime prompt. The split-locale test expectations are untouched.
- `stores/chat.contract.test.ts` drops the two singer names before it compares the resolved tool lists, because whether the karaoke stores can be created is not what that test asserts and it differs between a focused run and the full suite.
- The library cache in `stores/karaoke.ts` merges instead of replacing. A window can list only part of the library (the stage has been observed with one song while settings lists three), and a shorter listing used to overwrite the cache, so `pickSong` with "any" returned the same song every time. `mergeCachedSongs()` unions the fresh listing with the cache by id (fresh wins), assigns the union back to `songs` so every window picks from the full library, and `removeSong` prunes the cache entry.
- `builtIn_singSong` takes `song` as a required string with the sentinel `"any"`. An optional parameter made the model emit empty tool arguments on a generic request, and a gateway rejection of those arguments made it stop sending tools for the rest of the session. `normaliseSongRequest()` maps `any` and the empty string to "no title", which `pickSong` turns into a random pick.
- The karaoke tools are appended to every chat request in `stores/chat.ts`, next to the wake-word and judge tools. The request's tool list came from `llmToolsStore` references plus those unconditional entries only, so a `registerKaraokeTools()` / `defaultActive` registration never reached the model.
- **A song waits for the reply.** `requestSing()` does not start playback; it queues the song in `pendingSongId` and `startQueuedSong()` plays it once the character has finished talking. The wait is `waitForSpeechSettled()` (`libs/speech/wait-for-speech-settled.ts`). `Stage.vue` reports its open speech turns through `attachStage({ isSpeechBusy })`, and the reply turn of the same chat round is already open when the tool runs, so the song stays queued until that turn's playback drained; a 500 ms settle window then catches a second response that starts right after it, and a 90 s cap stops a stuck producer from holding the song forever. Watching `speaking.nowSpeaking` was not enough: the tool runs before the reply's first token exists, so the earlier fixed 1.5 s grace period raced the answer and often started the song over it. A newer request, `requestStop()`, or the end of the song cancels a queued one, and the tool result says it starts after the reply rather than claiming it is already playing. The tool description tells the model to keep that reply short.
- **Nothing talks over the song.** `libs/speech/singing-gate.ts` holds the `singing` flag that the player sets in `play()` and clears in `stop()`. Two gates read it: `Stage.vue` returns `synthesize: async () => null` for a reply composed while a song plays (the same shape the mute switch uses), so the answer stays in the chat and never enters the playback queue; and the speech host refuses an `open` command whose purpose is `answer` or `notification` (`silentWhileSinging`), so a Spark reaction arriving from any window is omitted instead of waiting behind the last note. `read-aloud` is deliberately allowed, because that is the owner asking for that text. An omitted reply is not replayed when the song ends.
- Still pending: the lyrics overlay and the `visemes.json` timeline driver (the mouth currently follows the vocal audio through upstream's pyoko-web lip sync).

## Language of model-written text

- Fork-only. Upstream lets the model answer, write memories, and label tool calls in whatever language it picks, so a persona that drifts writes memories and tool labels in that language while the app's own chrome (card, texts, sparks) is correctly localized. Observed live: an English-only conversation produced German memories and a German `Sing song` row.
- `composables/use-airi-runtime-prompt.ts` appends `LANGUAGE_PROMPT`: answer, and write tool arguments, in the language of the owner's latest message. It is deliberately not pinned to English, so a non-English owner keeps working, and it is a plain string rather than an i18n key for the same reason as `KARAOKE_PROMPT` (a locale missing a key blanks the runtime prompt).
- `tools/memory.ts` says the memory title and body follow the language of the owner's message.
- `stores/ai/chat-llm/tool-call-summary.ts` asks `call_summary` for the owner's language instead of "the language of your reply", because the reply is the thing that drifts.
- The karaoke rows do not use the model's line at all: `localCallLabel()` in `components/scenarios/chat/components/tool-call-group.vue` resolves `stage.chat.tool-calls.karaoke.sing` / `.stop` through `te()` with an English fallback, added to `packages/i18n/src/locales/en/stage.yaml`. Those labels are app chrome, so they follow the UI locale like the rest of the window. Other tools keep the model's summary unchanged.
- These rules steer the model but cannot force it; the deterministic part is the label above. A memory already stored in the wrong language keeps biasing the persona until it is deleted or rewritten with `builtIn_rewriteMemory`.

## Updating to a new upstream release

The patch is the source of truth. Do not merge `upstream/main` into local `main` as the sync
mechanism.

1. Verify the patch matches local `main` byte-for-byte before syncing.
2. Fetch `upstream/main`.
3. Create a fresh sync branch at `upstream/main`.
4. Apply the customization patch with `git apply --3way`.
5. Resolve conflicts by preserving the intent described above. Check whether a custom fix was
   already merged upstream before keeping a duplicate copy.
6. Install and validate:
   ```bash
   pnpm install
   pnpm typecheck
   pnpm --filter @proj-airi/stage-shared exec vitest run src/beat-sync src/vrm-animations.test.ts
   pnpm --filter @proj-airi/stage-ui exec vitest run src/stores/modules/airi-card.test.ts src/constants/prompts/vrm-act.test.ts --project node
   pnpm --filter @proj-airi/stage-ui-three exec vitest run src/composables/vrm/animation.test.ts
   pnpm --filter @proj-airi/stage-tamagotchi build:unpack
   ```
7. Build and live-test the AppImage, open a PR, merge with a merge commit, and fast-forward local
   `main`.
8. Regenerate the portable patch from the new upstream base and update `patches/README.md`.

## Guardrails

- Do not commit `dist/`, `out/`, `node_modules/`, user configuration, or absolute launcher paths.
- Let upstream own `pnpm-lock.yaml` unless a custom dependency change requires an update; then
  regenerate it with `pnpm install`.
- Do not carry a custom Electron version unless upstream is missing a required fix.
- Keep user-specific desktop entries under `~/.local/share/applications`, not in this repository.
- Record future custom behavior in this file before or alongside the code change.

// app.js - bootstrap and wiring for the creator-focused NovaCut Studio UI
import {
  state, on, emit, newProject, getMedia, addTrack,
  undo, redo, deserialize, timelineDuration, setPlayhead,
  splitAtPlayhead, deleteSelection, selectedClip, selectClip, clearSelection,
  addClipToTrack, compatible, getTrack, clipsSorted, setTransition, setClipProp,
  findClipTrack, reconcileTrack, removeMedia, clipEnd, addMediaInfo, getClip, getClipAt,
  addSubtitleCue, importSubtitleCues, updateSubtitleCue, removeSubtitleCue,
  setSubtitleStyle, replaceSubtitleCues, applyCaptionStyle,
  setSubtitleProfile, // Sprint 30B (task-66): CJK/bilingual subtitle pipeline GUI
  setProjectPreset, setProjectFormat, setProjectName,
  addMarker, updateMarker, setBrand, setMix, setTrackRole, setClipFit,
  setBeats, toggleBeatGrid, applyMontage, insertCard, pushHistory, allClips,
  setAutoCutSilences, setAutoCutOpts, applyAutoCutPlan, applyTranscriptPlan, splitClipAt, makeClip,
  createMulticamGroup, removeMulticamGroup, removeAngleFromGroup, getGroupForClip,
  addComment, removeComment, getCommentsAt, importReviewComments,
  setMediaTags, setMediaRating, addMediaKeyword, removeMediaKeyword,
  relinkMediaBatch, MEDIA_KIND_EXTS, // Sprint 26C (task-58): batch relink wizard
  getProxyPath, // Sprint 27 (task-59): session proxy registry read for the health scan
  ensureProxy, shouldAutoProxy, // Sprint 35 (task-71 item 7): auto-proxy pass
  addProtectedPause, removeProtectedPause, protectedPausesFor, // Sprint 29B (task-64): Auto Cut Review Flow
  setTrackAudioChain, getTrackAudioChain, clearTrackAudioChain, // Sprint 40B (task-79): per-track audio chain state (ONE history step each)
  saveCoverPlan, getCoverPlan, listCoverPlanIds, removeCoverPlan, // Sprint 41 (task-80 item 3): the plan-cover registry (Cover Studio save/load + Shorts 'plan' resolution)
  replaceSegmentWithAudio, // Sprint 47 (task-85): the destructive overdub segment-swap API (ONE history step)
  MIN_TRANSITION, // Sprint 58B (task-101): the chain applier's transition mirror reads the store's own minimum
  setTrackProp // Sprint 63B (task-111): the generic track-prop writer - the repair model persists on track.audioRepair (ONE history step)
} from './store.js';
// S30-B: cuesToSrt dropped from this import - the ⬇ Export SRT path now rides
// cuesToSrtProfiled. S41 (task-80 item 4): cuesToVtt dropped too - the ⬇
// Export (.vtt) path + the publish-pack subsVtt target now ride the S41
// cuesToVttProfiled twin. Both plain generators stay golden-pinned in
// subtitles.js tests (creator.test.mjs).
import {
  parseSubtitles, isSubtitleFile, splitCuePunchy,
  attachWords, clearWords, hasWordTimings, sanitizeWordTimings,
  // Sprint 30B (task-66): the S30-A profile engine - cuesToSrtProfiled drives
  // the ⬇ Export (.srt) path; the registry/lookup/breaking helpers drive the
  // Captions-tab profile picker + the live line-break preview.
  cuesToSrtProfiled, SUBTITLE_PROFILES, SUBTITLE_PROFILE_IDS,
  // Sprint 41 (task-80 item 4): the profiled VTT twin - the ⬇ Export (.vtt)
  // path + the publish-pack subsVtt target ride it.
  cuesToVttProfiled,
  profileById, profileMaxLineChars, breakCjkLine, hasCjk
} from './subtitles.js';
import { tokenizeCue, estimateWordTimings, alignWordTimings, parseWordTimings, wordRangeBounds } from './wordtiming.js';
// Sprint 22 (task-50): the shipped Transcript Editing engine (S21-A) + the
// GUI session helpers appended to it in S22 (planRemovedClipIds - the
// fully-consumed clips a plan deletes; clampSelectionRange - drag/shift-click
// selection math; computeChipWindow - the virtualized chip-flow window math).
// Sprint 42 (task-81) appends the Round-2 helpers: bulkTimingTargets +
// runBulkEstimation (the ⏱ bulk auto-timing batch) and hitsToCueIndexes
// (the transcript-search box maps footageSearch hits onto cue highlights).
// Pure ESM (imports wordtiming.js + util.js only), so it runs in the
// renderer, the headless CLI and the hermetic tests alike.
import {
  buildTranscriptModel, deleteWordRange, findFillerWords, planFillerCuts,
  summarizeTranscript, normalizeFillerList, FILLER_WORDS,
  planRemovedClipIds, clampSelectionRange, computeChipWindow,
  bulkTimingTargets, runBulkEstimation, hitsToCueIndexes
} from './transcript.js';
import { uid, clamp, fmtTC, fmtDur, download, FIT_MODES, FIT_IDS, TRANSITION_NAMES, TRANSITION_LIST } from './util.js';
// Sprint 54B (task-97): the S54-A macro recorder engine (READ-ONLY this sprint)
// - the GUI routes the user's editing actions through its strict wrappers while
// a recording session is active and drives record/stop/replay from the Studio
// macro card. Namespace import on purpose: the wrapper names (setClipProp,
// addClipToTrack, ...) collide with the store's named imports above, so every
// routed call site says macro.X explicitly.
import * as macro from './macro.js';
// Sprint 56B (task-99): the S56-A project-template engine (READ-ONLY this
// sprint) - the gallery/save/new-from-template flows call extractTemplate /
// applyTemplate / createLibrary / serializeLibrary / parseLibrary / listLibrary
// through this namespace. Namespace import on purpose (the macro.js precedent):
// the engine names are generic and the call sites say projectTemplate.X.
import * as projectTemplate from './projectTemplate.js';
// Sprint 58B (task-101): the S58-A automation-chains engine (READ-ONLY this
// sprint) - the builder composes chains with buildChain, previews them with
// chainToPatch and persists them with serializeChainLibrary/deserializeChainLibrary
// through this namespace. Namespace import on purpose (the macro.js /
// projectTemplate.js precedent): the engine names are generic and the call
// sites say chainEngine.X.
import * as chainEngine from './chain.js';
import {
  PROJECT_PRESETS, EXPORT_TARGETS, CAPTION_STYLES, CARD_STYLES, CARD_TEMPLATES,
  BRAND_PALETTES, PRESET_IDS, // PRESET_IDS: the chain builder's preset-step selector (S58-B)
  presetIdFor, aspectLabel, getPreset, captionStyle, paletteById
} from './presets.js';
// Sprint 38B (task-77): snapClipBoundaries + beatCoverage are the pure GUI
// helpers extracted into beat.js; montageToBeats is the S38-A planner the
// ⚡ Auto-montage to beat dialog rides.
import { detectBeats, snapClipBoundaries, beatCoverage } from './beat.js';
// Sprint 39B (task-78): the S39-A pacing engine (commit c421aa3) + the pure
// GUI session helpers appended to it in S39-B (analysePacing - the one-call
// composition; pacingSilenceTargets - the silence-target decision;
// resolveSuggestionTarget - the clip/hold a suggestion points at). Pure ESM
// (zero dependencies), so the same module serves the renderer and the tests.
import { PACING_DEFAULTS, analysePacing, pacingSilenceTargets, resolveSuggestionTarget } from './pacing.js';
// Sprint 40B (task-79): the S40-A audio chain engine (commit 744994b) + the
// pure GUI session helpers appended to it in S40-B (acbEffectiveChain - the
// bypass-SKIP editor view; acbParamStep - schema-derived slider steps;
// acbDirtyJson - the canonical unsaved-changes comparison). audiochain.js is
// dependency-free by contract, so the same module serves renderer and tests.
import {
  CHAIN_STAGES, CHAIN_STAGE_IDS, CHAIN_PRESET_IDS, presetChain, chainToFilters,
  acbEffectiveChain, acbParamStep, acbDirtyJson
} from './audiochain.js';
import { planMontage, shotLengthForBpm, montageToBeats } from './montage.js';
// Sprint 29B (task-64): the S29-A review engine (reviewAutoCutPlan + the pure
// acceptAll/rejectAll/toggleItem verdict helpers) + the sensitivity presets.
import {
  planAutoCut, AUTO_CUT_DEFAULTS, reviewAutoCutPlan, acceptAll, rejectAll, toggleItem,
  AUTOCUT_PRESETS, presetById
} from './autocut.js';
import {
  SCENE_DEFAULTS, planSceneMarkers, sceneCandidates, mapSourceRange,
  setSceneData, getSceneData, clearSceneData, allSceneData
} from './scenes.js';
// Sprint 13B (task-33): the shipped multicam engine + the GUI helpers and
// switch-preview session cache appended to it in S13-B.
// Sprint 33B (task-67): the S33-A podcast auto-switch engine (audioEnergyPlan
// + driftCorrection) + the pure GUI helpers appended to it in S33-B
// (extractWarnings/planStats/driftStats) + the preview-cache reader the
// apply flow uses for the cached proposal.
import {
  correlationSync, planAngleSwitches, flattenMulticamPlan,
  setSwitchPreview, clearSwitchPreview, getSwitchPreview,
  angleBadgeLabel, groupColor, planDurationForGroup, planBoundariesForGroup,
  multicamFragmentLayout, MULTICAM_NAME_MAX,
  audioEnergyPlan, driftCorrection, extractWarnings, planStats, driftStats
} from './multicam.js';
// Sprint 14B (task-34): the shipped cover engine + the pure GUI helpers
// appended to it in S14-B (field visibility, preview-fit math, cover-crop
// math, the frame image layer and variant export names). Sprint 23B (task-52)
// adds the S23-A context-preview surface (registry, mockup frame geometry,
// crop rules, pack names) + the S23-B pure helpers (grid cell rects, the
// mockup paint-order mapping).
import {
  COVER_TEMPLATES, COVER_SIZES, buildCoverPlan, buildVariantSet, coverFileName,
  coverFieldsForTemplate, coverPreviewFit, coverImageCrop,
  coverWithFrame, coverVariantFileName,
  COVER_CONTEXT_IDS, COVER_CONTEXT_DEFAULT_SCALE, COVER_CONTEXT_SCALE_RANGE,
  coverContextFrame, coverThumbRect, contextPackNames,
  coverGridCells, coverMockupSteps,
  // Sprint 35 (task-71 item 8): thumbnail A/B pack - exact-spec export pack +
  // phone-scale legibility preview (covers.js appends, still pure).
  coverExportSpec, buildCoverExportPack, coverPackFileName,
  coverDataUrlBytes, nextCoverExportQuality, phonePreviewMetrics,
  PHONE_PREVIEW_WIDTH, PHONE_LEGIBLE_MIN_PX, COVER_EXPORT_TARGET_BYTES,
  // Sprint 41 (task-80 item 3): the plan-cover registry normalizers + the
  // plan-name cap (the modal input mirrors it).
  COVER_PLAN_NAME_MAX, normalizeCoverPlanId,
  // Sprint 48 (task-86 item 1): the cap decision (the save button mirrors
  // it) + the cap constant (the section's count chip mirrors it).
  COVER_PLAN_LIMIT, coverPlanSaveVerdict
} from './covers.js';
// Sprint 32B (task-68): the Shorts Factory v2 GUI rides the S32-A engine
// (score breakdown ledger, reframeCropX bias geometry, coverSource/titleText
// model) plus the pure helpers appended to highlights.js in S32-B
// (BREAKDOWN_COMPONENT_KEYS, breakdownComponents).
import {
  planShorts, shortsSummary, HIGHLIGHT_DEFAULTS,
  reframeCropX, REFRAME_BIAS_IDS, COVER_SOURCE_TYPES, breakdownComponents,
  // Sprint 41 (task-80 item 5): the deterministic column-energy motion
  // analysis engine (frames -> per-column energy -> centroid -> bias hint).
  columnEnergyFromGrayFrames, centroidFromColumnEnergy, motionBiasFromCentroid,
  MOTION_ANALYSIS_DEFAULTS
} from './highlights.js';
// Sprint 24B (task-53): the shipped Repurposing Pipeline 2.0 engine (S24-A,
// commit 935f6be - buildShortExportPlan/planShortsBatch) + the pure GUI
// helpers appended to it in S24-B (shortReframeDefault, prepareShortItems,
// shortsBatchPaths, shortJobToQueueSpec). Sprint 32B (task-68) adds the S32-B
// cover sidecar helpers (shortCoverSidecarPath, shortCoverFrameTime). The
// engine is pure; the GUI half lives in the shorts section below.
import {
  buildShortExportPlan, planShortsBatch, SHORT_PIPELINE_DEFAULTS,
  shortReframeDefault, prepareShortItems, shortsBatchPaths, shortJobToQueueSpec,
  shortCoverSidecarPath, shortCoverFrameTime
} from './shortspipeline.js';
// Sprint 31B (task-69): the S31-A publish pack engine (commit e7bf086) + the
// pure GUI helpers appended to it in S31-B (target groups, default prefix,
// persisted-preset normalization, the queue-settings composition contract,
// batch paths). The engine is pure; the GUI half lives in the publish-pack
// section below.
import {
  PACK_TARGETS, PACK_TARGET_IDS, DEFAULT_PACKS, PACK_IDS, publishPackPlan,
  packTargetGroups, packDefaultPrefix, packSanitizeTargetList,
  packCustomPresetNormalize, packVideoQueueSettings, packBurnInQueueSettings,
  packBatchPaths
} from './publishpack.js';
// Sprint 37B (task-76): the S37-A Spoken-Word Footage Search engine (commit
// 9f15904 - buildSearchIndex / querySearch / suggestBrollFromQuery; research
// signal N22). Pure ESM (imports wordtiming.js + util.js + mediaorg.js only),
// so the same module serves the renderer, the headless CLI (`transcript-
// search`) and the hermetic tests. The GUI half lives in the find-moment
// section below.
import { buildSearchIndex, querySearch, suggestBrollFromQuery } from './footageSearch.js';
import { drawCard, cardFileName } from './cards.js';
import {
  TEMPLATE_CATALOG, templateById, buildTemplate,
  defaultTemplateOpts, overlayPhaseBoundary,
  // Sprint 34 (task-70): the sponsor-block plan fragment (card + brand-safe
  // lower third + mix patch) and its pseudo-template descriptor for the
  // Templates modal list.
  SPONSOR_TEMPLATE, buildSponsorBlock, SPONSOR_DEFAULTS
} from './templates.js';
// Sprint 34 (task-70): upload metadata - markers become chapters and the
// Captions tab can download the description skeleton. Pure ESM (no imports).
import { chaptersFromProject, descriptionSkeleton, SPONSOR_MARKER_PREFIX } from './uploadmeta.js';
import { listSfx } from './sfx.js';
import { TTS_MAX_CHARS, sanitizeTtsText, clampRate, clampPitch } from './tts.js';
import { KEYFRAME_PROPS, addKeyframe, resolveTransform, kenBurnsPunchIn } from './keyframes.js'; // Sprint 39B: kenBurnsPunchIn is the shipped punch-in builder the zoom-in suggestion rides
import * as preview from './preview.js';
import { initTimeline, renderCtxMenu, serializeProject, redrawTimeline, zoomFit } from './timeline.js';
import { initProps, keyAt } from './props.js';
import {
  runExport, isExporting, setFontDir,
  enqueueExports, cancelExportJob, cancelAllExports, clearFinishedExports,
  getExportQueue, onExportQueueChange
} from './exporter.js';
// Sprint 53B (task-96): the S53-A Render Queue v2 pure engine (READ-ONLY) -
// priority tiers + dependency resolution wired into the export dock below.
// Pure ESM, no DOM, deterministic; it never imports exporter.js and this
// import cannot create a cycle.
import {
  QUEUE_PRIORITIES, normalizePriority, orderJobs, resolveDependencies, blockedBy
} from './queueModel.js';
// Sprint 55B (task-98): the S55-A Batch-from-data engine (READ-ONLY) + the
// S16 recipe surface the batch selector feeds. batch.js is pure ESM (its only
// imports are templates.js / recipes.js / util.js - no cycles); recipes.js is
// the shipped recipe engine whose executeRecipe is THE recipe applier the
// batch rows compose with (deliverable 3).
import {
  parseCsv, buildBatchSpec, previewVariations, variationQueueSpec,
  BATCH_TEMPLATE_FIELDS, BATCH_RECIPE_PATCH_FIELDS
} from './batch.js';
// Sprint 57B (task-100): the S57-A Unattended Batch Render engine (READ-ONLY) -
// buildBatchRun / runBatch / runSummary / resumeFromFailure wired into the
// batch render dialog below. Pure ESM (its only import is queueModel.js - no
// cycle); the UNATTENDED contract (zero dialogs, failures as data) lives in
// the engine - this sprint only wires the GUI/exporter hooks.
import {
  BATCH_STATUSES, buildBatchRun, runBatch, runSummary, resumeFromFailure
} from './batchRender.js';
import { executeRecipe, BUILTIN_RECIPES } from './recipes.js';
// Sprint 58B (task-101): RECIPE_FORMAT/RECIPE_VERSION wrap a composed chain
// patch (patch.ops) into the recipe shape executeRecipe consumes - the chain
// applier rides THE recipe execution path, ONE undo scope. (A second import
// statement on purpose: the S55-B pin owns the line above byte-identically.)
import { RECIPE_FORMAT, RECIPE_VERSION } from './recipes.js';
// Sprint 61B (task-107): the S61-A Per-Platform Loudness Targets engine
// (renderer/js/loudness.js - READ-ONLY this sprint; dependency-free pure ESM,
// no cycle) + the S65-A metering engine's readMeter (renderer/js/metering.js -
// READ-ONLY compose: the measured-readout cross-check runs the SAME measurement
// text through both engines and renders the agreement). loudnormArgs is the
// byte-parity-pinned filter builder (pinned against audiochain's loudnorm
// stage in tests/loudness.test.mjs) - the GUI never hand-shapes a loudnorm
// string.
import {
  LOUDNESS_TARGET_IDS, targetFor, loudnormArgs,
  measureLoudnessArgs, parseLoudnessMeasure, masterToTarget
} from './loudness.js';
import { readMeter } from './metering.js';
// Sprint 62B (task-110): the S62-A Ducking Editor & Sidechain Routing engine
// (renderer/js/ducking.js - READ-ONLY this sprint; dependency-free pure ESM,
// commit 05867da). DUCKING_SCHEMA is the single source of truth for the
// editor's control ranges (product ranges, strict subsets of the verified
// FFmpeg sidechaincompress option ranges); DUCKING_DEFAULTS encodes the
// SHIPPED ducking (the byte-stability contract: no editor state IS the
// existing behaviour); normalizeDucking repairs junk; duckingFilterArgs is
// the byte-parity sidechaincompress builder (the GUI never hand-shapes a
// filter string); resolveSidechainSource routes the trigger track.
import {
  DUCKING_SCHEMA, DUCKING_DEFAULTS, normalizeDucking, duckingFilterArgs,
  resolveSidechainSource
} from './ducking.js';
// Sprint 63B (task-111): the S63-A Audio-Repair Presets engine
// (renderer/js/audiorepair.js - READ-ONLY this sprint; imports audiochain.js
// only, commit 8e89e4d). REPAIR_PRESETS is the single source of truth for
// the editor's param controls (schema-per-param, product ranges - strict
// subsets of the empirically verified FFmpeg option ranges);
// REPAIR_CANONICAL_ORDER is the fixed signal order (deClick, deHum, denoise,
// deEss - the preview composes in it regardless of the UI order);
// normalizeRepairOptions/repairPresetParams repair junk + hand over fresh
// default copies; composeRepairChains is the repair-half builder and
// composeWithAudioChain slots the repairs IN FRONT of the S40-B stages (the
// GUI never hand-shapes a filter string).
import {
  REPAIR_PRESETS, REPAIR_PRESET_IDS, REPAIR_CANONICAL_ORDER,
  normalizeRepairOptions, repairPresetParams,
  composeRepairChains, composeWithAudioChain
} from './audiorepair.js';
// Sprint 64B (task-112): the S64-A Mastering Chain Presets engine
// (renderer/js/mastering.js - READ-ONLY this sprint; imports audiochain.js +
// loudness.js, commit 6b1eabf). MASTERING_PRESETS is the frozen registry the
// picker offers (podcastMaster / musicMaster / voiceMaster / broadcastMaster -
// each the documented N40 workflow: EQ -> compressor -> limiter, composed
// with a loudness target as the final stage); MASTERING_PRESET_IDS is the
// picker's single source of truth; applyMasteringTarget composes the chosen
// S61 loudness target into the chain (target=undefined keeps the preset's OWN
// target) and carries the warnings in the result; masteringChainToFilters is
// the pure preview composer (the GUI never hand-shapes a filter string).
import {
  MASTERING_PRESETS, MASTERING_PRESET_IDS, applyMasteringTarget,
  masteringChainToFilters
} from './mastering.js';
// Sprint 65B (task-113): the S65-A Audio Metering engine
// (renderer/js/metering.js - READ-ONLY this sprint; dependency-free pure
// ESM, commit 7d79ef3). METER_KINDS is the frozen registry the kind picker
// offers (ebur128 / astats / volumedetect - the single source of truth, the
// acb precedent); meterArgs(kind, src?) shapes the exact FFmpeg argv that
// produces each reading (the house -hide_banner -i src -af filter -f null -
// shape - the measure-contract line renders it and a future measure IPC
// would splice it; the GUI never runs a process). readMeter (the S61-B
// import above, untouched) stays the ONE display contract the meter rows
// render: { kind, lufs, peak, rms }, every value number|null. (A second
// import statement on purpose: the S61-B pin owns the readMeter line above
// byte-identically - the recipes.js precedent.)
import { METER_KINDS, meterArgs } from './metering.js';
// Sprint 15B (task-32): the encoder catalog engine. bestEncoder() picks the
// ranked hardware encoder (or the x264 fallback) for the dialog's Auto mode -
// the default ranking stays H.264-only (frozen contract). Sprint 15D
// follow-up B (task-41): HW_PREFERENCE_ALL adds the HEVC/AV1 hardware
// families for membership checks; the KNOWN_ENCODERS set is not exported, so
// the dialog mirrors it below (EXPORTABLE_ENCODERS). encoders.js is
// import-safe in the renderer (no DOM, no top-level node: imports).
import { bestEncoder, HW_PREFERENCE_ALL } from './encoders.js';
// Sprint 17B (task-37): the shipped Review & Feedback engine + the pure GUI
// helpers appended to it in S17-B (comment dedupe key, annotation-op repair,
// annotation-to-comment matching, review-doc builder). feedback.js is
// dependency-free, so this import cannot create a cycle.
import {
  parseReviewDocument, buildReviewDocument, contactSheetLayout, FEEDBACK_LIMITS
} from './feedback.js';
// Sprint 18B (task-42): the shipped S18-A media-org engine + the pure GUI
// helpers appended to it in S18-B (byte formatting, diskusage size mapping,
// snapshot-stamp parsing, B-roll suggestions, short-shot intervals).
// Sprint 27 (task-59) adds the project health math (projectHealthReport +
// HEALTH_THRESHOLDS) appended to the same pure module.
import {
  smartAlbumQuery, diskReportRows, diskSizesFromFiles, formatBytes,
  parseSnapshotStamp, suggestBroll, shortShotIntervals, clampMediaRating,
  restorePlan, RETENTION_CAP, MEDIA_TAG_MAX, MEDIA_TAG_CHAR_MAX,
  MEDIA_KEYWORD_MAX, MEDIA_KEYWORD_CHAR_MAX,
  projectHealthReport,
  // Sprint 50 (task-88): the media-bin grouping engine (pure half of the
  // color-coded collapsible groups: groupMedia + the pinned mode enum; the
  // palette colors ride the groups themselves)
  groupMedia, MEDIA_GROUP_MODES
} from './mediaorg.js';
// Sprint 19A (task-43): i18n infrastructure - catalogs, t(), locale state.
// Pure ESM module (no DOM at import). Locale persistence rides the house
// ui-prefs file below (the S8 tour flag lives there too); the data-i18n
// walker + onLocaleChange subscriber re-render every extracted surface.
import {
  t, dataLabel, getLocale, setLocale, initLocale, setLocaleStore, onLocaleChange,
  LOCALE_LABELS, SUPPORTED_LOCALES
} from './i18n.js';

const $ = (id) => document.getElementById(id);

// ---------- status + toasts ----------
function setStatus(msg) {
  const el = $('status-msg');
  if (el) el.textContent = msg;
}

const TOAST_ICON = { good: '✅', warn: '💡', bad: '⚠️', info: '✨' };
function toast(msg, kind = 'good', ms = 3400) {
  const wrap = $('toast-wrap');
  if (!wrap) return;
  const el = document.createElement('div');
  el.className = 'toast ' + kind;
  const icon = document.createElement('span');
  icon.textContent = TOAST_ICON[kind] || '✨';
  const text = document.createElement('span');
  text.textContent = String(msg);
  el.append(icon, text);
  wrap.appendChild(el);
  setTimeout(() => {
    el.classList.add('out');
    setTimeout(() => el.remove(), 260);
  }, Math.max(1200, ms));
}

// ---------- media token (fetched once, reused for every /__media/ URL) ----------
let mediaToken = '';
let mediaTokenReady = false;
let mediaTokenPromise = null;
function loadMediaToken() {
  if (!mediaTokenPromise) {
    const supported = !!(window.api && typeof window.api.mediaToken === 'function');
    const p = supported ? Promise.resolve(window.api.mediaToken()) : Promise.resolve('');
    mediaTokenPromise = p
      .then(t => { mediaToken = t || ''; })
      .catch(() => { mediaToken = ''; })
      .finally(() => { mediaTokenReady = true; });
  }
  return mediaTokenPromise;
}
function withToken(url) {
  if (!url) return url;
  let base = url, params = [];
  const qi = url.indexOf('?');
  if (qi >= 0) {
    base = url.slice(0, qi);
    params = url.slice(qi + 1).split('&').filter(p => p && !/^t=/.test(p));
  }
  if (mediaToken) params.push('t=' + encodeURIComponent(mediaToken));
  return params.length ? base + '?' + params.join('&') : base;
}
function mediaUrl(media) {
  const base = '/__media/' + encodeURIComponent(media.path);
  return mediaToken ? base + '?t=' + encodeURIComponent(mediaToken) : base;
}

// ---------- media import ----------
async function generateThumb(m) {
  try {
    await loadMediaToken();
    const ud = await window.api.userData();
    const dir = ud + '\\thumbs';
    const outPath = dir + '\\' + m.id + '.jpg';
    const t = Math.min(1, (m.duration || 1) * 0.25);
    const ok = await window.api.thumb(m.path, t, outPath);
    if (ok) {
      m.thumbUrl = '/__media/' + encodeURIComponent(outPath);
      emit('media');
    }
  } catch (e) { /* thumbnails are optional */ }
}

async function importMedia(paths) {
  // Windows paths are case-insensitive and may mix separators: compare normalized
  // forms so the same file cannot be imported twice (L-12).
  const normPath = (p) => String(p || '').replace(/[\\/]+/g, '/').toLowerCase();
  const added = [];
  // Sprint 35 (task-71 item 1): import robustness feedback. Odd/VFR rates and
  // 10-bit media used to be absorbed silently (CapCut parity gap). store.
  // snapImportFps (via addMediaInfo) snaps the rate; the probe carries vfr +
  // bitDepth hints. Notes are collected per file and surface as ONE warning
  // toast after the batch (no toast spam on a 50-file import).
  const importNotes = [];
  for (const p of paths) {
    if (state.project.media.some(m => normPath(m.path) === normPath(p))) continue;
    try {
      const info = await window.api.probe(p);
      const m = addMediaInfo(info);
      added.push(m);
      generateThumb(m);
      if (info && typeof info === 'object') {
        if (Number.isFinite(Number(info.fps)) && m.fps !== Number(info.fps)) {
          importNotes.push(t('toast.import.fps', { name: m.name, from: info.fps, to: m.fps }));
        }
        if (info.vfr) importNotes.push(t('toast.import.vfr', { name: m.name }));
        if (Number(info.bitDepth) >= 10) importNotes.push(t('toast.import.bit10', { name: m.name, bits: info.bitDepth }));
      }
    } catch (e) {
      console.error('probe failed', p, e);
    }
  }
  if (importNotes.length) toast(importNotes.join(' · '), 'warn', 7000);
  if (added.length) {
    emit('media');
    renderMediaBin();
    renderBrandPicker();
    // S35 (task-71 item 7): a big import may cross the auto-proxy threshold.
    void maybeAutoProxy('import');
  }
  return added;
}

// ---------- auto-proxies (Sprint 35, task-71 item 7) ----------
// "Don't make me think about proxies." Before: the session proxy registry was
// purely lazy - a proxy rendered the first time the preview needed one, so a
// big project paid 4K decode cost on every scrub until then, and nobody knew
// proxies existed. Now: store.shouldAutoProxy's threshold (>= 24 clips OR any
// 4K+ video media) + the ui-prefs 'autoProxies' toggle (default ON, studio
// panel) trigger an eager ensureProxy pass when a project is OPENED (file
// open + recovery) or after a big IMPORT. Bounded concurrency (2 - proxy
// renders are CPU-heavy; ensureProxy already dedupes in-flight per media),
// status-bar progress feedback, and a session guard so one load never runs
// the pass twice. Exports always use the originals (main.js media:proxy).
const AUTO_PROXY_CONCURRENCY = 2;
let autoProxyRunFor = null; // session guard: signature of the last pass

async function readAutoProxyPref() {
  try {
    const prefs = await readUiPrefs();
    return prefs.autoProxies !== false; // default ON; only an explicit false turns it off
  } catch (e) { return true; }
}

async function maybeAutoProxy(reason) {
  try {
    if (!(await readAutoProxyPref())) return;
    const clips = allClips();
    if (!shouldAutoProxy(state.project.media, clips.length)) return;
    // Cheap signature guard (not a hash): file + media count + clip count.
    const sig = `${state.currentFile || ''}|${state.project.media.length}|${clips.length}|${reason}`;
    if (autoProxyRunFor === sig) return;
    const candidates = state.project.media.filter(m =>
      m && m.hasVideo && m.kind !== 'image' && typeof m.path === 'string' && m.path
      && !getProxyPath(m.id));
    if (!candidates.length) return;
    autoProxyRunFor = sig;
    setStatus(t('proxy.auto.running', { n: candidates.length }));
    let done = 0;
    const queue = [...candidates];
    const worker = async () => {
      for (;;) {
        const m = queue.shift();
        if (!m) break;
        await ensureProxy(m); // null on failure: preview keeps the original (no toast by design)
        done++;
        setStatus(t('proxy.auto.progress', { done, total: candidates.length }));
      }
    };
    await Promise.all(Array.from(
      { length: Math.min(AUTO_PROXY_CONCURRENCY, queue.length) }, () => worker()));
    toast(t('proxy.auto.done', { n: candidates.length }), 'info', 5200);
    setStatus(t('proxy.auto.done.status', { n: candidates.length }));
  } catch (e) { /* auto-proxies must never block editing */ }
}

function wireProxyPrefs() {
  const box = $('proj-autoproxy');
  if (!box) return;
  readAutoProxyPref().then(on => { box.checked = on; });
  box.addEventListener('change', () => {
    void writeUiPrefs({ autoProxies: box.checked });
    if (box.checked) void maybeAutoProxy('toggle');
  });
}

// ---------- media bin ----------
// Sprint 18B (task-42): the bin grew organization controls - per-media tag
// chips, a 0-5 star rating widget and keyword tokens (all through the S18-A
// store APIs, so every real change is ONE undo step), a session multi-select
// with a bulk bar ("tag 50 clips" = Ctrl+click + one prompt), and an optional
// smart-album filter mode (see the Sprint 18B section below).
function mediaKindBadge(m) {
  if (m.kind === 'audio') return 'AUDIO';
  if (m.kind === 'image') return 'IMAGE';
  return m.hasAudio ? 'VIDEO' : 'VIDEO';
}

// Session selection over the media library (bulk tag/rate flows). Deliberately
// NOT state.selection: that Set holds TIMELINE clip ids and the timeline owns
// it - media selection is a panel-local concern and must never leak into clip
// selection, the project file or the undo history.
const mediaSelection = new Set();

function renderMediaBin() {
  const list = $('media-list');
  if (!list) return;
  const empty = $('media-empty');
  list.innerHTML = '';
  // prune the selection to media that still exist (removeMedia / new project)
  const alive = new Set(state.project.media.map(m => m.id));
  for (const id of [...mediaSelection]) if (!alive.has(id)) mediaSelection.delete(id);
  const media = mediaBinList();
  if (empty) empty.classList.toggle('hidden', state.project.media.length > 0);
  updateMediaBulkBar();
  updateMediaAlbumBar();
  // Sprint 50 (task-88): the bin can fold into COLOR-CODED COLLAPSIBLE
  // GROUPS (kind / tag) - the Group picker above the list. 'none' is one
  // header-less flat section, so the item markup below is the single render
  // path for every grouping mode (no forked item builders).
  for (const sec of mediaGroupSections(media)) {
    if (sec.key !== null) {
      list.appendChild(renderMediaGroupHead(sec));
      if (mediaGroupCollapsed.has(sec.key)) continue;
    }
    for (const m of sec.media) {
    const item = document.createElement('div');
    item.className = 'media-item' + (mediaSelection.has(m.id) ? ' selected' : '');
    item.draggable = true;
    // S19-B a11y: keyboard-discoverable + operable rows. Enter = the dblclick
    // action (add at playhead), Space = the click action (select). data-mid
    // lets re-renders hand focus back to the same row.
    item.dataset.mid = m.id;
    item.tabIndex = 0;
    item.setAttribute('role', 'listitem');
    item.setAttribute('aria-label',
      `${m.name}, ${m.kind === 'image' ? t('media.kind.still') : fmtDur(m.duration)} - ${t('media.item.keys.aria')}`);
    item.title = `${m.name}\n${m.path}\nDrag to the timeline · double-click to add at the playhead\nClick to select · Ctrl+click adds · hover for tags ★ rating keywords`;
    // top row: thumb + name/dur + badge + stars (the original layout + stars)
    const top = document.createElement('div');
    top.className = 'media-top';
    if (m.thumbUrl) {
      const img = document.createElement('img');
      img.className = 'media-thumb';
      img.src = withToken(m.thumbUrl);
      img.alt = '';
      top.appendChild(img);
    } else {
      const thumb = document.createElement('div');
      thumb.className = 'media-thumb icon';
      thumb.textContent = m.kind === 'video' ? '🎬' : m.kind === 'audio' ? '🎵' : '🖼️';
      top.appendChild(thumb);
    }
    const meta = document.createElement('div');
    meta.className = 'media-meta';
    const name = document.createElement('div');
    name.className = 'media-name';
    name.textContent = m.name;
    const dur = document.createElement('div');
    dur.className = 'media-dur';
    dur.textContent = m.kind === 'image' ? t('media.kind.still') : fmtDur(m.duration);
    meta.append(name, dur);
    const badge = document.createElement('span');
    badge.className = 'media-badge';
    badge.textContent = mediaKindBadge(m);
    top.append(meta, badge, renderMediaStars(m));
    // org row (revealed on hover/selection via CSS): tag chips, keyword
    // tokens and their add buttons
    const org = document.createElement('div');
    org.className = 'media-org';
    renderMediaOrgRow(m, org);
    item.append(top, org);

    item.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData('text/novacut-media', m.id);
      e.dataTransfer.effectAllowed = 'copy';
    });
    // click-to-select (the timeline's model): plain click selects only this
    // media (clicking the sole selection clears it), Ctrl/Meta/Shift adds or
    // toggles. Detail >= 2 belongs to the dblclick handler. S19-B: the same
    // logic backs the Space key, so keyboard and mouse behave identically.
    const clickSelect = (additive) => {
      if (additive) {
        if (mediaSelection.has(m.id)) mediaSelection.delete(m.id);
        else mediaSelection.add(m.id);
      } else if (mediaSelection.size === 1 && mediaSelection.has(m.id)) {
        mediaSelection.clear();
      } else {
        mediaSelection.clear();
        mediaSelection.add(m.id);
      }
      renderMediaBin();
    };
    item.addEventListener('click', (e) => {
      if (e.detail >= 2) return;
      clickSelect(e.ctrlKey || e.metaKey || e.shiftKey);
    });
    // S19-B a11y: Enter adds at the playhead (the dblclick action), Space
    // selects (the click action). stopPropagation keeps the global wireKeys
    // shortcuts (Space = play/pause) from double-firing on the row.
    item.addEventListener('keydown', (e) => {
      if (e.target !== item) return; // nested controls (stars, chips) own their keys
      if (e.key === 'Enter') {
        e.preventDefault(); e.stopPropagation();
        addMediaAtPlayhead(m);
      } else if (e.key === ' ') {
        e.preventDefault(); e.stopPropagation();
        clickSelect(e.ctrlKey || e.metaKey || e.shiftKey);
        // dataset scan (not a selector): media ids come from project files
        const again = [...list.children].find(el => el.dataset && el.dataset.mid === m.id);
        if (again) again.focus();
      }
    });
    item.addEventListener('dblclick', () => addMediaAtPlayhead(m));
    item.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const items = [
        { label: 'Add to Timeline at Playhead', fn: () => addMediaAtPlayhead(m) },
        { label: 'Add to End of Track', fn: () => addMediaAtEnd(m) },
        { sep: true },
        { label: '🏷 Add tag…', fn: () => bulkTag([m.id]) },
        { label: '★ Rate…', fn: () => bulkRate([m.id]) },
        { label: '🔑 Add keyword…', fn: () => bulkKeyword([m.id]) },
        { sep: true },
        { label: 'Use as Brand Watermark', fn: () => useAsBrand(m) },
        { sep: true },
        { label: 'Remove from Library', danger: true, fn: () => {
          const n = state.project.tracks.reduce((s, t) => s + t.clips.filter(c => c.mediaId === m.id).length, 0);
          const msg = n
            ? `Remove "${m.name}" from the library? This also deletes ${n} clip(s) from the timeline.`
            : `Remove "${m.name}" from the library?`;
          if (!confirm(msg)) return;
          removeMedia(m.id);
          mediaSelection.delete(m.id);
          preview.releaseMedia(m.id);
          renderMediaBin();
          renderBrandPicker();
          setStatus(t('status.media.removed', { name: m.name }));
        } }
      ];
      renderCtxMenu($('ctxmenu'), e.clientX, e.clientY, items);
    });
    list.appendChild(item);
    } // inner per-media loop (Sprint 50 grouping sections)
  } // outer section loop (Sprint 50 grouping)
}

// ---------- media bin grouping (Sprint 50, task-88) ----------
// The GUI half of the mediaorg.js groupMedia engine: the Group picker folds
// the bin into color-coded collapsible groups. DECISIONS (documented):
//   - STATE HOME: the mode + the collapsed keys ride the house ui-prefs file
//     (keys 'mediaGroupMode' / 'mediaGroupCollapsed') - the same file as the
//     smart albums and the tour flag, never the .ncproj (S18-B album
//     precedent: projects stay shareable, UI state stays machine-local).
//   - WATCH-FOLDER AUTO-IMPORT was considered and DEFERRED: it needs new
//     main-process fs.watch IPC + preload surface + a folder picker - a
//     different risk class than this renderer-only polish (task-88 scope).
//   - Standalone SORT (by name/rating) was also deferred: smart albums
//     already cover sorting concerns; grouping + collapse + count badges is
//     the everyday-organization win (research signal N32).
let mediaGroupMode = 'none';              // 'none' | 'kind' | 'tag' (MEDIA_GROUP_MODES)
const mediaGroupCollapsed = new Set();    // collapsed group keys (session + ui-prefs)

async function loadMediaGroupPrefs() {
  try {
    const prefs = await readUiPrefs();
    const mode = typeof prefs.mediaGroupMode === 'string' ? prefs.mediaGroupMode : 'none';
    mediaGroupMode = MEDIA_GROUP_MODES.includes(mode) ? mode : 'none';
    mediaGroupCollapsed.clear();
    if (Array.isArray(prefs.mediaGroupCollapsed)) {
      for (const k of prefs.mediaGroupCollapsed) {
        if (typeof k === 'string' && k) mediaGroupCollapsed.add(k);
      }
    }
  } catch (e) { /* unreadable prefs: Off + nothing collapsed */ }
  const sel = $('media-group-mode');
  if (sel) sel.value = mediaGroupMode;
}

function persistMediaGroupPrefs() {
  try {
    void writeUiPrefs({ mediaGroupMode, mediaGroupCollapsed: [...mediaGroupCollapsed] });
  } catch (e) { /* grouping prefs must never break the bin */ }
}

// The sections the bin renders: 'none' -> one header-less flat section
// (key null), kind/tag -> the groupMedia groups (key '' = the untagged/other
// bucket, which still gets a header).
function mediaGroupSections(media) {
  if (mediaGroupMode === 'none') return [{ key: null, color: null, media }];
  return groupMedia(media, mediaGroupMode).groups;
}

// The group label for a section key: kind mode uses the catalog kind keys
// (unknown kinds fall back to the raw token), tag mode uses "#tag" (the ''
// bucket reads "Untagged").
function mediaGroupLabel(key) {
  if (mediaGroupMode === 'tag') {
    return key === '' ? t('media.group.untagged') : '#' + key;
  }
  if (key === 'video') return t('media.group.kind.video');
  if (key === 'image') return t('media.group.kind.image');
  if (key === 'audio') return t('media.group.kind.audio');
  return key === '' ? t('media.group.kind.other') : key;
}

// The collapsible group header: color chip + label + count badge + arrow.
// A real <button> (keyboard-operable, S19-B house style); the click toggles
// the key in the collapsed set, persists and re-renders.
function renderMediaGroupHead(sec) {
  const collapsed = mediaGroupCollapsed.has(sec.key);
  const head = document.createElement('div');
  head.className = 'media-group-head';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'media-group-toggle';
  btn.setAttribute('aria-expanded', String(!collapsed));
  const label = mediaGroupLabel(sec.key);
  btn.title = t('media.group.toggle.title', { label });
  const arrow = document.createElement('span');
  arrow.className = 'media-group-arrow';
  arrow.textContent = collapsed ? '▸' : '▾';
  arrow.setAttribute('aria-hidden', 'true');
  const chip = document.createElement('span');
  chip.className = 'media-group-chip';
  chip.style.background = sec.color || 'var(--nc-accent)';
  chip.setAttribute('aria-hidden', 'true');
  const name = document.createElement('span');
  name.className = 'media-group-name';
  name.textContent = label;
  const count = document.createElement('span');
  count.className = 'media-group-count';
  count.textContent = String(sec.media.length);
  btn.append(arrow, chip, name, count);
  btn.addEventListener('click', () => {
    if (mediaGroupCollapsed.has(sec.key)) mediaGroupCollapsed.delete(sec.key);
    else mediaGroupCollapsed.add(sec.key);
    persistMediaGroupPrefs();
    renderMediaBin();
  });
  head.appendChild(btn);
  return head;
}

// ?dev=1 parity: set the mode programmatically (validates against the pinned
// enum, mirrors the select, persists + re-renders) and read the session state.
function setMediaGroupMode(mode) {
  mediaGroupMode = MEDIA_GROUP_MODES.includes(mode) ? mode : 'none';
  const sel = $('media-group-mode');
  if (sel) sel.value = mediaGroupMode;
  persistMediaGroupPrefs();
  renderMediaBin();
  return mediaGroupMode;
}

// The star rating widget: 5 stars, click to set, click the current rating to
// clear (setMediaRating(null) is the canonical unrated shape). S19-B a11y:
// real <button>s (keyboard + screen-reader reachable) styled as glyphs; the
// group carries the rating label, each star its own "rate N" name.
function renderMediaStars(m) {
  const wrap = document.createElement('span');
  wrap.className = 'media-stars';
  wrap.setAttribute('role', 'group');
  wrap.setAttribute('aria-label', t('media.rating.aria'));
  wrap.title = t('media.stars.title');
  const rating = clampMediaRating(m.rating); // null when unrated/junk
  for (let i = 1; i <= 5; i++) {
    const s = document.createElement('button');
    s.type = 'button';
    s.className = 'media-star' + (rating !== null && i <= rating ? ' on' : '');
    s.textContent = '★';
    s.setAttribute('aria-label', t('media.star.aria', { n: i }));
    s.addEventListener('click', (e) => {
      e.stopPropagation(); // never toggles the selection
      const cur = clampMediaRating(m.rating);
      if (setMediaRating(m.id, cur === i ? null : i)) {
        renderMediaBin();
        // hand focus back to the same star after the re-render (dataset scan:
        // media ids come from project files, never a selector)
        const host = $('media-list');
        const againItem = host && [...host.children].find(el => el.dataset && el.dataset.mid === m.id);
        const againStar = againItem && againItem.querySelectorAll('.media-star')[i - 1];
        if (againStar) againStar.focus();
      }
    });
    wrap.appendChild(s);
  }
  return wrap;
}

// Tag chips + keyword tokens + their add buttons. Chips carry a ✕ that removes
// exactly that token (the store APIs normalize case, so "Beach" === "beach").
function renderMediaOrgRow(m, org) {
  const tags = Array.isArray(m.tags) ? m.tags : [];
  for (const tag of tags) {
    const chip = document.createElement('span');
    chip.className = 'org-chip tag';
    const label = document.createElement('span');
    label.textContent = '#' + tag;
    const x = document.createElement('button');
    x.className = 'chip-x';
    x.type = 'button';
    x.textContent = '✕';
    x.title = t('media.tag.remove', { tag });
    x.setAttribute('aria-label', x.title);
    x.addEventListener('click', (e) => {
      e.stopPropagation();
      setMediaTags(m.id, tags.filter(v => v !== tag));
      renderMediaBin();
    });
    chip.append(label, x);
    org.appendChild(chip);
  }
  const keywords = Array.isArray(m.keywords) ? m.keywords : [];
  for (const k of keywords) {
    const chip = document.createElement('span');
    chip.className = 'org-chip kw';
    const label = document.createElement('span');
    label.textContent = k;
    const x = document.createElement('button');
    x.className = 'chip-x';
    x.type = 'button';
    x.textContent = '✕';
    x.title = t('media.kw.remove', { kw: k });
    x.setAttribute('aria-label', x.title);
    x.addEventListener('click', (e) => {
      e.stopPropagation();
      removeMediaKeyword(m.id, k);
      renderMediaBin();
    });
    chip.append(label, x);
    org.appendChild(chip);
  }
  addOrgTokenButton(m, 'tag', org);
  addOrgTokenButton(m, 'kw', org);
}

// The inline "＋ tag" / "＋ keyword" button: swaps itself for a small text
// input (Enter/blur commits, Escape cancels). The item stops being draggable
// while the input is open so text selection never drags the whole row.
function addOrgTokenButton(m, kind, org) {
  const item = org.closest('.media-item');
  const btn = document.createElement('button');
  btn.className = 'mini pill org-add';
  btn.type = 'button';
  btn.textContent = kind === 'tag' ? t('media.org.addtag') : t('media.org.addkw');
  btn.title = kind === 'tag'
    ? t('media.org.addtag.title', { max: MEDIA_TAG_MAX, chars: MEDIA_TAG_CHAR_MAX })
    : t('media.org.addkw.title', { max: MEDIA_KEYWORD_MAX });
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'org-input';
    input.placeholder = kind === 'tag' ? t('media.org.tag.ph') : t('media.org.kw.ph');
    input.maxLength = kind === 'tag' ? MEDIA_TAG_CHAR_MAX : MEDIA_KEYWORD_CHAR_MAX;
    input.setAttribute('aria-label', input.placeholder);
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      input.remove();
      btn.classList.remove('hidden');
      if (item) item.draggable = true;
    };
    const commit = () => {
      if (closed) return;
      const v = input.value.trim();
      if (!v) { close(); return; }
      let ok = false;
      if (kind === 'tag') {
        const tags = Array.isArray(m.tags) ? m.tags : [];
        ok = setMediaTags(m.id, [...tags, v]);
      } else {
        ok = addMediaKeyword(m.id, v);
      }
      if (!ok) {
        toast(kind === 'tag'
          ? t('media.org.dup.tag', { v: v.slice(0, MEDIA_TAG_CHAR_MAX), max: MEDIA_TAG_MAX })
          : t('media.org.dup.kw', { v: v.slice(0, MEDIA_KEYWORD_CHAR_MAX), max: MEDIA_KEYWORD_MAX }), 'warn', 3200);
      }
      close();
      renderMediaBin();
    };
    input.addEventListener('keydown', (e) => {
      e.stopPropagation(); // keep global shortcuts (incl. Esc) out of the input
      if (e.key === 'Enter') { e.preventDefault(); commit(); }
      else if (e.key === 'Escape') { e.preventDefault(); close(); }
    });
    input.addEventListener('blur', commit);
    input.addEventListener('click', (e) => e.stopPropagation());
    btn.classList.add('hidden');
    org.appendChild(input);
    input.focus();
    if (item) item.draggable = false;
  });
  org.appendChild(btn);
}

// ---------- media bulk bar (Sprint 18B) ----------
// "Tag 50 clips" in a few clicks: Ctrl+click (or All) to select, then one
// small dialog applies to the whole selection. The dialog is a MODAL, not
// window.prompt() - Electron does not support prompt() (verified on this
// build: it throws "prompt() is not supported"). Each store API call is its
// own undo step - the bulk run is N undo steps by design (the house has no
// bulk-mutation store API, and per-media undo granularity is the safer
// default here).
let bulkMode = 'tag';   // tag | rate | kw
let bulkIds = [];

function updateMediaBulkBar() {
  const bar = $('media-bulk-bar');
  if (!bar) return;
  bar.classList.toggle('hidden', mediaSelection.size === 0);
  const count = $('media-sel-count');
  if (count) count.textContent = t('bulk.count', { n: mediaSelection.size });
}

// S26-B: the per-mode copy is key-driven (the house t() contract) - the modal
// title/hint/placeholder resolve at render time in openBulkOrg(). The titles
// carry the {n} selection count so the Chinese word order stays natural.
const BULK_ORG_COPY = {
  tag: { titleKey: 'bulk.org.tag.title', hintKey: 'bulk.org.tag.hint', phKey: 'bulk.org.tag.ph' },
  rate: { titleKey: 'bulk.org.rate.title', hintKey: 'bulk.org.rate.hint', phKey: '' },
  kw: { titleKey: 'bulk.org.kw.title', hintKey: 'bulk.org.kw.hint', phKey: 'bulk.org.kw.ph' }
};

function openBulkOrg(mode, ids) {
  const list = ids.filter(id => getMedia(id));
  if (!list.length) { toast(t('bulk.selfirst'), 'warn'); return; }
  bulkMode = mode;
  bulkIds = list;
  const copy = BULK_ORG_COPY[mode];
  $('bulk-title').firstChild.textContent = t(copy.titleKey, { n: list.length });
  $('bulk-hint').textContent = t(copy.hintKey);
  $('bulk-input-row').classList.toggle('hidden', mode === 'rate');
  $('bulk-rate-row').classList.toggle('hidden', mode !== 'rate');
  $('bulk-input').value = '';
  $('bulk-input').placeholder = copy.phKey ? t(copy.phKey) : t('bulk.ph.default');
  if (mode === 'rate') $('bulk-rate').value = '3';
  $('bulk-modal').classList.remove('hidden');
  if (mode !== 'rate') $('bulk-input').focus();
}

function closeBulkOrg() {
  bulkIds = [];
  $('bulk-modal').classList.add('hidden');
}

function applyBulkOrg() {
  const ids = bulkIds.filter(id => getMedia(id));
  if (!ids.length) { closeBulkOrg(); return; }
  let changed = 0;
  let doneMsg = '';
  let noneMsg = '';
  if (bulkMode === 'tag') {
    const token = $('bulk-input').value.trim();
    if (!token) { toast(t('bulk.typetag'), 'warn'); return; }
    for (const id of ids) {
      const m = getMedia(id);
      const tags = Array.isArray(m.tags) ? m.tags : [];
      if (setMediaTags(id, [...tags, token])) changed++;
    }
    doneMsg = t('bulk.tag.done', { token: token.toLowerCase(), n: changed });
    noneMsg = t('bulk.tag.none');
    setStatus(t('bulk.tag.status', { n: changed }));
  } else if (bulkMode === 'rate') {
    const v = $('bulk-rate').value;
    const rating = v === 'clear' ? null : Number(v);
    for (const id of ids) if (setMediaRating(id, rating)) changed++;
    doneMsg = rating === null ? t('bulk.rate.cleared', { n: changed }) : t('bulk.rate.rated', { n: changed, rating });
    noneMsg = t('bulk.rate.none');
    setStatus(t('bulk.rate.status', { n: changed }));
  } else {
    const token = $('bulk-input').value.trim();
    if (!token) { toast(t('bulk.typekw'), 'warn'); return; }
    for (const id of ids) if (addMediaKeyword(id, token)) changed++;
    doneMsg = t('bulk.kw.done', { token: token.toLowerCase(), n: changed });
    noneMsg = t('bulk.kw.none');
    setStatus(t('bulk.kw.status', { n: changed }));
  }
  closeBulkOrg();
  renderMediaBin();
  toast(changed ? doneMsg : noneMsg, changed ? 'good' : 'info');
}

// Thin openers (the bulk bar buttons + the media context menu call these).
function bulkTag(ids) { openBulkOrg('tag', ids); }
function bulkRate(ids) { openBulkOrg('rate', ids); }
function bulkKeyword(ids) { openBulkOrg('kw', ids); }

function wireMediaOrg() {
  // Sprint 50 (task-88): the Group picker. The load path (loadMediaGroupPrefs,
  // boot) syncs the select value; a change validates against the pinned enum,
  // persists and re-renders the bin.
  const groupSel = $('media-group-mode');
  if (groupSel) {
    groupSel.value = mediaGroupMode;
    groupSel.addEventListener('change', () => {
      const v = groupSel.value;
      mediaGroupMode = MEDIA_GROUP_MODES.includes(v) ? v : 'none';
      persistMediaGroupPrefs();
      renderMediaBin();
    });
  }
  $('btn-bulk-tag').addEventListener('click', () => bulkTag([...mediaSelection]));
  $('btn-bulk-rate').addEventListener('click', () => bulkRate([...mediaSelection]));
  $('btn-bulk-kw').addEventListener('click', () => bulkKeyword([...mediaSelection]));
  $('btn-bulk-all').addEventListener('click', () => {
    for (const m of mediaBinList()) mediaSelection.add(m.id);
    renderMediaBin();
  });
  $('btn-bulk-clear').addEventListener('click', () => {
    mediaSelection.clear();
    renderMediaBin();
  });
  $('bulk-close').addEventListener('click', closeBulkOrg);
  $('bulk-cancel').addEventListener('click', closeBulkOrg);
  $('bulk-apply').addEventListener('click', applyBulkOrg);
  $('bulk-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); applyBulkOrg(); }
  });
}

function firstTrackFor(m) {
  return state.project.tracks.find(t => t.kind === (m.kind === 'audio' ? 'audio' : 'video') && compatible(t, m) && !t.locked)
    || state.project.tracks.find(t => compatible(t, m) && !t.locked);
}

function addMediaAtPlayhead(m) {
  const track = firstTrackFor(m);
  if (!track) { toast(t('toast.notrack'), 'warn'); return; }
  const eps = 1e-6;
  const occupied = track.clips.some(c => state.playhead >= c.start - eps && state.playhead < clipEnd(c) - eps);
  // S54-B: rides the macro wrapper (captured while a recording session is
  // active; pure pass-through with the store's return value outside one).
  macro.addClipToTrack(track.id, m.id, state.playhead);
  setStatus(occupied
    ? t('status.media.added.transition', { name: m.name, track: track.name })
    : t('status.media.added', { name: m.name, track: track.name }));
  refreshPreviewEmpty();
}

function addMediaAtEnd(m) {
  const track = firstTrackFor(m);
  if (!track) { toast(t('toast.notrack'), 'warn'); return; }
  let end = 0;
  for (const c of track.clips) end = Math.max(end, clipEnd(c));
  macro.addClipToTrack(track.id, m.id, end); // S54-B: rides the macro wrapper (see addMediaAtPlayhead)
  setStatus(t('status.media.addedend', { name: m.name, track: track.name }));
  refreshPreviewEmpty();
}

async function doImport() {
  const paths = await window.api.openMediaDialog();
  if (!paths.length) return;
  const subPaths = paths.filter(isSubtitleFile);
  const mediaPaths = paths.filter(p => !isSubtitleFile(p));
  if (mediaPaths.length) {
    setStatus(t('status.importing', { n: mediaPaths.length }));
    const added = await importMedia(mediaPaths);
    renderMediaBin();
    if (added.length) toast(t('toast.imported', { n: added.length }), 'good');
    setStatus(t('status.imported', { n: added.length }));
  }
  for (const sp of subPaths) {
    try {
      const text = await window.api.readProject(sp);
      const ext = sp.slice(sp.lastIndexOf('.'));
      const cues = parseSubtitles(text, ext);
      importSubtitleCues(cues);
      switchTab('subs');
      renderSubs();
      toast(t('subs.imported.cues', { n: cues.length }), 'good');
    } catch (e) {
      setStatus(t('subs.readfail', { message: e.message }));
    }
  }
}

async function importSubtitles() {
  const paths = await window.api.openMediaDialog();
  const subs = paths.filter(isSubtitleFile);
  if (!subs.length) { toast(t('subs.nofile'), 'warn'); return; }
  let total = 0;
  for (const sp of subs) {
    try {
      const text = await window.api.readProject(sp);
      const cues = parseSubtitles(text, sp.slice(sp.lastIndexOf('.')));
      importSubtitleCues(cues);
      total += cues.length;
    } catch (e) { toast(t('subs.readfailpath', { path: sp }), 'bad'); }
  }
  renderSubs();
  toast(t('subs.imported.cues', { n: total }), 'good');
}

// ---------- left panel tabs ----------
let subsTab = 'media';
const MIN_CUE_DURATION = 0.1;

function switchTab(tab) {
  subsTab = tab;
  for (const [id, name] of [['tab-media', 'media'], ['tab-subs', 'subs'], ['tab-project', 'project']]) {
    const btn = $(id);
    if (btn) btn.classList.toggle('active', tab === name);
  }
  $('media-view').classList.toggle('hidden', tab !== 'media');
  $('subs-view').classList.toggle('hidden', tab !== 'subs');
  $('project-view').classList.toggle('hidden', tab !== 'project');
  if (tab === 'subs') renderSubs();
  if (tab === 'project') renderStudio();
}

// ---------- captions ----------
function renderCaptionStyles() {
  const host = $('sub-styles');
  if (!host) return;
  host.innerHTML = '';
  const active = state.project.subtitleStyle.style;
  for (const st of CAPTION_STYLES) {
    const b = document.createElement('button');
    b.className = 'style-chip' + (active === st.id ? ' active' : '');
    const sw = document.createElement('span');
    sw.className = 'style-swatch';
    for (const c of st.swatch) {
      const i = document.createElement('i');
      i.style.background = c;
      sw.appendChild(i);
    }
    const label = document.createElement('span');
    // S26-B: data-driven label - the CAPTION_STYLES record stays pure data,
    // the name resolves through the catalog key map at render time.
    label.textContent = dataLabel('capstyle', st.id, null, st.label);
    b.append(sw, label);
    b.addEventListener('click', () => {
      applyCaptionStyle(st.patch, st.id);
      renderCaptionStyles();
      syncCaptionControls();
      toast(t('subs.style.toast', { label: dataLabel('capstyle', st.id, null, st.label) }), 'good', 1800);
    });
    host.appendChild(b);
  }
}

function syncCaptionControls() {
  const st = state.project.subtitleStyle;
  const set = (id, prop, val) => { const el = $(id); if (el) el[prop] = val; };
  set('sub-on', 'checked', st.on !== false);
  set('sub-bg', 'checked', !!st.bg);
  set('sub-outline', 'checked', st.outline !== false);
  set('sub-upper', 'checked', !!st.uppercase);
  set('sub-size', 'value', st.size);
  set('sub-bottom', 'value', st.bottom);
  set('sub-color', 'value', /^#[0-9a-fA-F]{6}$/.test(st.color || '') ? st.color : '#ffffff');
  set('sub-bgcolor', 'value', /^#[0-9a-fA-F]{6}$/.test(st.bgColor || '') ? st.bgColor : '#ff8fc7');
  set('sub-anim', 'value', st.animation || 'fade');
}

// ---------- S30-B (task-66): subtitle export profiles + line-break preview ----------
// The Captions tab carries a three-profile picker (YouTube SRT / Reels-Shorts
// burned-in / Generic SRT - the SUBTITLE_PROFILES registry in subtitles.js).
// The selection persists per project through store.setSubtitleProfile
// (project.subtitleProfile) and drives BOTH routes: the ⬇ Export SRT path
// (cuesToSrtProfiled re-wraps every cue line) and burned-in captions
// (exporter.js reads project.subtitleProfile). The legacy ABSENT state means
// "genericSrt default" (the profileById contract); the picker marks the
// EFFECTIVE profile active, so an untouched legacy project shows genericSrt
// selected and a chip click always writes an explicit id.
//
// The line-break preview wraps the cue under the playhead (else the first
// cue, else a built-in sample) with breakCjkLine at the profile's per-script
// limit - the SAME per-line logic cuesToSrtProfiled applies - so what the
// preview shows is exactly what the .srt export writes. The sample is mixed
// EN+zh and placed to FIRE kinsoku under all three profiles (reelsBurned
// rule B pushes 「 off line 1; youtubeSrt/genericSrt rule A pulls the closing
// marks back onto an overflowing line 1), so the kinsoku behaviour is visible
// even from a Latin-only project - which is also why a Latin-only source gets
// the sample appended below it.
const SUBPROFILE_PREVIEW_SAMPLE = 'Hello 为什么字幕需要断行「禁则处理」，让排版更专业。';

// Resolve the effective profile for rendering. No warning channel here on
// purpose: validate.js repairs unknown ids on load and the store write API
// rejects them, so an unknown id cannot reach this path; profileById's blank
// default (genericSrt, silently) is the documented behaviour. exportCaptions
// passes a warnings array instead and toasts it (the engine contract).
function subProfileEffective() {
  return profileById(state.project.subtitleProfile);
}

// The preview source (the cue under the playhead, else the first cue, else
// null) + its change sentinel - shared by renderSubProfilePreview and the
// playhead path (updateActiveCueHighlight) so the two can never diverge.
function subPreviewSource() {
  const cues = [...state.project.subtitles].sort((a, b) => a.start - b.start);
  return cues.find(c => state.playhead >= c.start && state.playhead < c.end) || cues[0] || null;
}
function subPreviewKey(active) {
  return (active ? active.start + '|' + active.end + '|' + active.text : '') +
    '\u0000' + state.project.subtitleProfile;
}

function renderSubtitleProfiles() {
  const host = $('sub-profile-row');
  if (!host) return;
  host.innerHTML = '';
  const effective = subProfileEffective();
  for (const id of SUBTITLE_PROFILE_IDS) {
    const p = SUBTITLE_PROFILES[id];
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'style-chip sub-profile-chip' + (effective.id === id ? ' active' : '');
    b.setAttribute('aria-pressed', String(effective.id === id));
    // S26-B data-driven label pattern: the registry stays pure data, the
    // name/notes resolve through the catalog key map at render time.
    const top = document.createElement('span');
    top.className = 'sub-profile-top';
    const name = document.createElement('span');
    name.className = 'sub-profile-name';
    name.textContent = dataLabel('subprofile', id, 'name', p.name);
    const badge = document.createElement('span');
    badge.className = 'sub-profile-badge';
    badge.textContent = p.format.toUpperCase(); // locale-neutral format token (SRT/ASS)
    top.append(name, badge);
    if (p.burnIn) {
      const burn = document.createElement('span');
      burn.className = 'sub-profile-badge burn';
      burn.textContent = '🔥 ' + t('subs.profile.burn.badge');
      top.appendChild(burn);
    }
    const meta = document.createElement('span');
    meta.className = 'sub-profile-meta';
    meta.textContent = `${p.maxLineChars} / ${p.cjkMaxLineChars}`; // Latin / CJK per-line caps
    b.append(top, meta);
    b.title = dataLabel('subprofile', id, 'notes', p.notes);
    b.addEventListener('click', () => {
      if (!setSubtitleProfile(id)) return; // no-op (same id already) or unknown id: nothing changed
      renderSubtitleProfiles();
      renderSubProfilePreview();
      toast(t('subs.profile.toast', { label: dataLabel('subprofile', id, 'name', p.name) }), 'good', 1800);
    });
    host.appendChild(b);
  }
}

// The live line-break preview: one div per wrapped line (the dashed line
// separators keep the breaker's structure - and any kinsoku adjustment -
// visible). Source order: the cue under the playhead, else the first cue,
// else the built-in sample; a Latin-only source ALSO gets the mixed EN+zh
// sample below it so the CJK breaking stays demoable.
let subPreviewSentinel = null;

function renderSubProfilePreview() {
  const head = $('sub-profile-preview-head');
  const body = $('sub-profile-preview-body');
  if (!head || !body) return;
  const profile = subProfileEffective();
  head.textContent = t('subs.profile.preview.head', {
    name: dataLabel('subprofile', profile.id, 'name', profile.name),
    latin: profile.maxLineChars,
    cjk: profile.cjkMaxLineChars
  });
  body.innerHTML = '';
  const active = subPreviewSource();
  subPreviewSentinel = subPreviewKey(active);
  // The same per-line wrapping cuesToSrtProfiled applies: forced segments
  // break independently, each at the profile's per-script limit.
  const wrap = (text) => text.split('\n').flatMap(line => breakCjkLine(line, profileMaxLineChars(profile, line)));
  const block = (text, labelKey) => {
    const lb = document.createElement('div');
    lb.className = 'sub-preview-label';
    lb.textContent = t(labelKey);
    body.appendChild(lb);
    const box = document.createElement('div');
    box.className = 'sub-preview-box';
    for (const line of wrap(text)) {
      const ln = document.createElement('div');
      ln.className = 'sub-preview-line';
      ln.textContent = line; // pre-wrap per line: the breaker's output, verbatim
      box.appendChild(ln);
    }
    body.appendChild(box);
  };
  const source = active ? String(active.text || '').trim() : '';
  if (source) {
    block(source, 'subs.profile.preview.cue');
    if (!hasCjk(source)) block(SUBPROFILE_PREVIEW_SAMPLE, 'subs.profile.preview.sample');
  } else {
    block(SUBPROFILE_PREVIEW_SAMPLE, 'subs.profile.preview.sample');
  }
}

function renderSubs() {
  const list = $('subs-list');
  if (!list) return;
  list.innerHTML = '';
  const cues = [...state.project.subtitles].sort((a, b) => a.start - b.start);
  for (const cue of cues) {
    const row = document.createElement('div');
    row.className = 'sub-cue';
    // remember the cue times so the playhead can move the "active" highlight
    // without rebuilding the list (which would destroy focused textareas)
    row.dataset.start = cue.start;
    row.dataset.end = cue.end;
    if (state.playhead >= cue.start && state.playhead < cue.end) row.classList.add('active');
    const times = document.createElement('div');
    times.className = 'sub-times';
    const si = document.createElement('input');
    si.type = 'number'; si.step = '0.1'; si.min = '0'; si.value = Math.round(cue.start * 100) / 100; si.title = t('subs.startsec');
    const arrow = document.createElement('span');
    arrow.textContent = '→'; arrow.style.color = 'var(--muted)';
    const ei = document.createElement('input');
    ei.type = 'number'; ei.step = '0.1'; ei.min = '0'; ei.value = Math.round(cue.end * 100) / 100; ei.title = t('subs.endsec');
    // ⏱ auto-time this cue from the audio underneath it (Sprint 11B)
    const auto = document.createElement('button');
    auto.className = 'mini sub-auto'; auto.textContent = '⏱';
    auto.title = t('subs.autotime.cue.title');
    auto.setAttribute('aria-label', t('subs.autotime.cue.aria'));
    auto.addEventListener('click', async () => {
      auto.disabled = true;
      try {
        const ok = await timeCueFromAudio(cue);
        if (ok) toast(t('subs.wordtimings.attached'), 'good', 2200);
      } finally {
        auto.disabled = false; // the list may have been rebuilt meanwhile; harmless either way
      }
    });
    const del = document.createElement('button');
    del.className = 'mini sub-del'; del.textContent = '✕'; del.title = t('subs.delcue');
    si.addEventListener('change', () => {
      const s = Math.max(0, parseFloat(si.value) || 0);
      let e = cue.end;
      if (!(e >= s + MIN_CUE_DURATION)) e = s + MIN_CUE_DURATION;
      updateSubtitleCue(cue.id, { start: s, end: e });
      si.value = Math.round(s * 100) / 100;
      ei.value = Math.round(e * 100) / 100;
    });
    ei.addEventListener('change', () => {
      const e = Math.max(MIN_CUE_DURATION, parseFloat(ei.value) || MIN_CUE_DURATION);
      let s = cue.start;
      if (!(e >= s + MIN_CUE_DURATION)) s = Math.max(0, e - MIN_CUE_DURATION);
      updateSubtitleCue(cue.id, { start: s, end: e });
      si.value = Math.round(s * 100) / 100;
      ei.value = Math.round(e * 100) / 100;
    });
    del.addEventListener('click', () => { removeSubtitleCue(cue.id); renderSubs(); });
    times.append(si, arrow, ei, auto, del);
    const ta = document.createElement('textarea');
    ta.rows = 2; ta.value = cue.text; ta.placeholder = 'Caption text…';
    ta.addEventListener('change', () => updateSubtitleCue(cue.id, { text: ta.value }));
    row.append(times, ta);
    // timing chip: word count + spoken range, with a ✕ that clears the layer
    if (hasWordTimings(cue)) {
      const ws = sanitizeWordTimings(cue.words);
      if (ws.length) {
        const chip = document.createElement('div');
        chip.className = 'sub-wordchip';
        const label = document.createElement('span');
        label.textContent = `⏱ ${ws.length} word${ws.length === 1 ? '' : 's'} · ${ws[0].start.toFixed(2)}–${ws[ws.length - 1].end.toFixed(2)}s`;
        const clr = document.createElement('button');
        clr.className = 'mini sub-wordclear'; clr.textContent = '✕';
        clr.title = t('subs.wordtimings.remove');
        clr.setAttribute('aria-label', t('subs.wordtimings.remove'));
        clr.addEventListener('click', () => {
          updateSubtitleCue(cue.id, clearWords(cue)); // one history step; clearWords drops the words key
        });
        chip.append(label, clr);
        row.insertBefore(chip, ta); // between the time inputs and the text box
      }
    }
    list.appendChild(row);
  }
  if (!cues.length) {
    const hint = document.createElement('div');
    hint.className = 'empty-sub';
    hint.textContent = t('subs.empty.hint');
    list.appendChild(hint);
  }
  const hintEl = $('subs-hint');
  if (hintEl) hintEl.textContent = cues.length === 1 ? t('subs.hint.count.one') : t('subs.hint.count.many', { n: cues.length });
  renderCaptionStyles();
  syncCaptionControls();
  // S30-B: the profile picker + line-break preview ride every cue/profile change
  renderSubtitleProfiles();
  renderSubProfilePreview();
}

// Playback fires 'playhead' ~60x/s. Rebuilding the caption list each tick
// would destroy a focused textarea and lose typed characters, so only move
// the "active" highlight between rows; real cue/style changes rebuild via
// the existing 'change' handler.
function updateActiveCueHighlight() {
  const list = $('subs-list');
  if (!list || subsTab !== 'subs') return;
  for (const row of list.children) {
    const start = parseFloat(row.dataset.start);
    const end = parseFloat(row.dataset.end);
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
    row.classList.toggle('active', state.playhead >= start && state.playhead < end);
  }
  // S30-B: the line-break preview sources the cue under the playhead -
  // recompute the sentinel and re-render only when the active cue actually
  // changes (playhead ticks run ~60x/s during playback; renderSubs already
  // re-rendered after any cue/profile edit).
  const key = subPreviewKey(subPreviewSource());
  if (key !== subPreviewSentinel) renderSubProfilePreview();
}

function splitLongCues() {
  const MAX = 42;
  const cues = [...state.project.subtitles].sort((a, b) => a.start - b.start);
  const out = [];
  let changed = false;
  for (const cue of cues) {
    const words = String(cue.text || '').split(/\s+/).filter(Boolean);
    const chunks = [];
    let cur = '';
    for (const w of words) {
      const next = cur ? cur + ' ' + w : w;
      if (next.length > MAX && cur) { chunks.push(cur); cur = w; } else cur = next;
    }
    if (cur) chunks.push(cur);
    if (chunks.length <= 1) { out.push(cue); continue; }
    changed = true;
    const total = Math.max(0.6, cue.end - cue.start);
    const per = total / chunks.length;
    chunks.forEach((t, i) => {
      out.push({
        id: i === 0 ? cue.id : uid(),
        start: Math.round((cue.start + i * per) * 100) / 100,
        end: Math.round((cue.start + (i + 1) * per) * 100) / 100,
        text: t
      });
    });
  }
  if (!changed) { toast(t('subs.split.none'), 'warn'); return; }
  replaceSubtitleCues(out);
  renderSubs();
  toast(t('subs.split.done', { n: out.length }), 'good');
}

// ✂ Punchy: break every cue into short phrases (≤5 words / ≤32 chars, see
// splitCuePunchy — emphasis markup stays intact) and re-time the fragments
// across the original cue window, weighted by each fragment's word count.
// One history step via replaceSubtitleCues(); the first fragment keeps the
// original cue id, the rest get fresh ones (same pattern as splitLongCues).
function splitCuesPunchy() {
  const cues = [...state.project.subtitles].sort((a, b) => a.start - b.start);
  const out = [];
  let splitCount = 0;
  for (const cue of cues) {
    const frags = splitCuePunchy(cue.text);
    if (frags.length <= 1) { out.push(cue); continue; }
    splitCount++;
    const total = Math.max(0.6, cue.end - cue.start);
    const weights = frags.map(f => Math.max(1, String(f).split(/\s+/).filter(Boolean).length));
    const totalW = weights.reduce((a, b) => a + b, 0);
    const bounds = [Math.round(cue.start * 100) / 100];
    let acc = 0;
    for (const w of weights) {
      acc += w;
      let b = Math.round((cue.start + total * (acc / totalW)) * 100) / 100;
      // rounding must never invert or collapse the fragment boundaries
      if (b <= bounds[bounds.length - 1]) b = Math.round((bounds[bounds.length - 1] + 0.01) * 100) / 100;
      bounds.push(b);
    }
    frags.forEach((t, i) => {
      out.push({ id: i === 0 ? cue.id : uid(), start: bounds[i], end: bounds[i + 1], text: t });
    });
  }
  if (!splitCount) { toast(t('subs.punchy.none'), 'warn'); return; }
  replaceSubtitleCues(out);
  renderSubs();
  toast(splitCount === 1 ? t('subs.punchy.done.one', { cues: splitCount, phrases: out.length }) : t('subs.punchy.done.many', { cues: splitCount, phrases: out.length }), 'good');
}

// ---------- word-level timing (Sprint 11B: transcript-era captions) ----------
// The wordtiming.js engine (Sprint 11A) owns the math - tokenizeCue,
// estimateWordTimings, alignWordTimings, parseWordTimings - and subtitles.js
// owns the cue shape (attachWords/clearWords/hasWordTimings). This section is
// the wiring: where the PCM comes from, which clip feeds a cue window, and
// how results land in the store.
//
// PCM source: the exact path analyseBeats uses for /__media/ URLs - fetch
// (mediaUrl() carries the per-launch token) -> arrayBuffer -> WebAudio
// decodeAudioData -> mono mixdown. Decoding is the expensive part, so every
// source is decoded at most once per project (wordAudioCache below, cleared
// on project change like the scene cache).
//
// History: a single-cue run goes through updateSubtitleCue (one step, the
// cue-edit pattern). A bulk run pushes ONE history step and patches every cue
// in one pass - splitLongCues/splitCuesPunchy's bulk pattern - because
// replaceSubtitleCues only keeps id/start/end/text and would drop the words.

// mediaId -> { samples: Float32Array (mono mixdown), sampleRate }. Session-
// local; cleared on project change (media ids never cross projects anyway,
// this is a memory guard: decoded buffers are large).
const wordAudioCache = new Map();
function clearWordAudioCache() { wordAudioCache.clear(); }

// Fetch + decode one media file through analyseBeats' path. Always closes the
// AudioContext (leaked contexts accumulate - see analyseBeats) and caches the
// mono mixdown per mediaId.
async function getWordAudio(media) {
  if (!media) return null;
  const hit = wordAudioCache.get(media.id);
  if (hit) return hit;
  await loadMediaToken(); // idempotent: boot already fetched it, cheap insurance
  const res = await fetch(mediaUrl(media));
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const buf = await res.arrayBuffer();
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) throw new Error('AudioContext unavailable');
  const ac = new AC();
  try {
    const audio = await ac.decodeAudioData(buf.slice(0));
    const ch = Math.max(1, audio.numberOfChannels);
    const mono = new Float32Array(audio.length);
    for (let c = 0; c < ch; c++) {
      const data = audio.getChannelData(c);
      for (let i = 0; i < data.length; i++) mono[i] += data[i] / ch;
    }
    const rec = { samples: mono, sampleRate: audio.sampleRate };
    wordAudioCache.set(media.id, rec);
    return rec;
  } finally {
    try { await ac.close(); } catch (e) { /* already closed */ }
  }
}

// Which clip carries the speech for a cue window? Voice-role tracks first
// (that is where voiceover lives), then any other audio track, then video
// clips whose media actually has an audio stream. Within a priority the best
// cover wins: a clip containing the whole window beats a partial overlap.
function findSpeechClip(cueStart, cueEnd) {
  let best = null;
  for (const track of state.project.tracks || []) {
    for (const clip of track.clips || []) {
      const media = getMedia(clip.mediaId);
      if (!media || media.kind === 'image') continue;
      if (media.kind !== 'audio' && !media.hasAudio) continue;
      const cs = Number(clip.start);
      const ce = cs + (Number(clip.duration) || 0);
      if (!(Number.isFinite(cs) && Number.isFinite(ce)) || !(ce > cueStart && cs < cueEnd)) continue;
      const priority = track.kind !== 'audio' ? 2 : (track.role === 'voice' ? 0 : 1);
      const overlap = Math.min(ce, cueEnd) - Math.max(cs, cueStart);
      const full = cs <= cueStart && ce >= cueEnd ? 1 : 0;
      const score = full * 2 + overlap; // full cover outranks any overlap size
      if (!best || priority < best.priority || (priority === best.priority && score > best.score)) {
        best = { track, clip, media, priority, score };
      }
    }
  }
  return best;
}

// Slice [cueStart, cueEnd] out of the decoded source through the clip's
// timeline->source mapping (source second = inPoint + (t - clipStart) * speed).
// Parts of the window the clip does not cover stay zero, so estimateWordTimings
// always receives a buffer covering exactly the cue window (its contract:
// sample i maps to cueStart + i / sampleRate).
function sliceCueWindow(audio, found, cueStart, cueEnd) {
  const { clip } = found;
  const sp = Number(clip.speed);
  const speed = Number.isFinite(sp) && sp > 0 ? sp : 1;
  const inPoint = Number.isFinite(Number(clip.inPoint)) ? Number(clip.inPoint) : 0;
  const clipStart = Number.isFinite(Number(clip.start)) ? Number(clip.start) : 0;
  const srcStart = inPoint + (cueStart - clipStart) * speed;
  const sr = audio.sampleRate;
  const winLen = Math.max(1, Math.round((cueEnd - cueStart) * sr));
  const out = new Float32Array(winLen);
  const from = Math.max(0, Math.floor(srcStart * sr));
  const to = Math.min(audio.samples.length, Math.ceil((srcStart + (cueEnd - cueStart) * speed) * sr));
  if (to > from) {
    const dest = Math.max(0, from - Math.floor(srcStart * sr));
    const copy = Math.min(winLen - dest, to - from);
    if (copy > 0) out.set(audio.samples.subarray(from, from + copy), dest);
  }
  return out;
}

// Estimate + attach word timings for ONE cue (the per-row ⏱ button). Returns
// true when the cue received timings. Never throws: empty text, missing audio
// and decode failures surface as friendly toasts. updateSubtitleCue keeps the
// cue-edit history pattern: one undo step per run.
async function timeCueFromAudio(cue) {
  const tokens = tokenizeCue(cue.text);
  if (!tokens.length) { toast(t('subs.autotime.cue.nowords'), 'warn'); return false; }
  const found = findSpeechClip(cue.start, cue.end);
  if (!found) {
    toast(t('subs.autotime.cue.noaudio'), 'warn', 4600);
    return false;
  }
  let audio;
  try {
    audio = await getWordAudio(found.media);
  } catch (e) {
    toast(t('subs.autotime.cue.decodefail', { name: found.media.name, message: e.message }), 'bad', 4600);
    return false;
  }
  const samples = sliceCueWindow(audio, found, cue.start, cue.end);
  const timings = estimateWordTimings({
    samples, sampleRate: audio.sampleRate, words: tokens, cueStart: cue.start, cueEnd: cue.end
  });
  const words = timings.length ? attachWords(cue, timings).words : null;
  if (!words) { toast(t('subs.autotime.cue.estfail'), 'warn'); return false; }
  updateSubtitleCue(cue.id, { words });
  return true;
}

// ⏱ Time all cues (bulk): one decode per source (wordAudioCache), one history
// step for the whole run. Cues that cannot be timed (empty text, no audio
// underneath, undecodable media) are skipped and counted, never fatal.
async function timeAllCues() {
  const cues = [...state.project.subtitles].sort((a, b) => a.start - b.start);
  if (!cues.length) { toast(t('subs.autotime.none'), 'warn'); return; }
  setStatus(t('subs.autotime.status'));
  const patches = []; // { cue, words } - applied in ONE history step below
  let skipped = 0;
  const failedMedia = new Set(); // a source that failed to decode once will not retry within this run
  for (const cue of cues) {
    const tokens = tokenizeCue(cue.text);
    if (!tokens.length) { skipped++; continue; }
    const found = findSpeechClip(cue.start, cue.end);
    if (!found || failedMedia.has(found.media.id)) { skipped++; continue; }
    try {
      const audio = await getWordAudio(found.media);
      const samples = sliceCueWindow(audio, found, cue.start, cue.end);
      const timings = estimateWordTimings({
        samples, sampleRate: audio.sampleRate, words: tokens, cueStart: cue.start, cueEnd: cue.end
      });
      const words = timings.length ? attachWords(cue, timings).words : null;
      if (words) patches.push({ cue, words });
      else skipped++;
    } catch (e) {
      failedMedia.add(found.media.id);
      skipped++;
    }
  }
  if (!patches.length) {
    toast(t('subs.autotime.nonefailed'), 'warn', 4600);
    setStatus(t('subs.autotime.status.none'));
    return;
  }
  pushHistory(); // ONE undo step for the whole bulk run
  for (const p of patches) p.cue.words = p.words;
  emit('change');
  renderSubs();
  const timed = patches.length;
  toast((timed === 1 ? t('subs.autotime.done.one', { n: timed }) : t('subs.autotime.done.many', { n: timed })) + (skipped ? t('subs.autotime.skipped', { n: skipped }) : ''), 'good');
  setStatus(timed === 1 ? t('subs.autotime.status.one', { n: timed }) : t('subs.autotime.status.many', { n: timed }));
}

// ⬆ Import word timings: whisper-style JSON -> alignWordTimings against EVERY
// cue concatenated in timeline order. GLOBAL alignment (one pass over the full
// token list, cues slice their share back out) instead of per-cue sequential
// passes: alignWordTimings is greedy-in-order and carries its cursor across
// the whole list, which is exactly the "match the transcript to the cues in
// order" contract. Imported times are treated as TIMELINE seconds as-is (the
// engine's convention) - a file timed against a source that starts mid-
// timeline must be re-based first. Cues whose words all went unmatched keep
// whatever timings they had; unmatched words are reported, never fatal.
async function importWordTimings() {
  // Sprint 12B: main.js now exposes a dedicated word-timing picker (JSON
  // filter first, All Files escape hatch). Older preloads only carry the
  // generic dialogs, so fall back to openProjectDialog when the new method
  // is missing; readProject reads any text file and yields '' when the path
  // is gone.
  const pick = (window.api && typeof window.api.openWordTimings === 'function')
    ? window.api.openWordTimings
    : window.api.openProjectDialog;
  const p = await pick();
  if (!p) return;
  let text;
  try {
    text = await window.api.readProject(p);
  } catch (e) {
    toast(t('subs.readfailpath', { path: p }), 'bad');
    return;
  }
  const parsed = parseWordTimings(text);
  if (!parsed) {
    // Sprint 34 (task-70): actionable guidance - the whisper-JSON shapes the
    // parser accepts, plus the 🎙 ASR audio hand-off that produces the file.
    toast(t('subs.wordimport.badfile') + ' ' + t('subs.wordimport.badfile.hint'), 'bad', 8000);
    return;
  }
  const cues = [...state.project.subtitles].sort((a, b) => a.start - b.start);
  if (!cues.length) { toast(t('subs.wordimport.nocues'), 'warn'); return; }
  // full token list across cues in timeline order -> one global alignment
  const groups = [];
  const allTokens = [];
  for (const cue of cues) {
    const toks = tokenizeCue(cue.text);
    groups.push({ cue, count: toks.length });
    allTokens.push(...toks);
  }
  const aligned = alignWordTimings(allTokens, parsed);
  const patches = [];
  let matched = 0;
  let cursor = 0;
  for (const g of groups) {
    const slice = aligned.slice(cursor, cursor + g.count);
    cursor += g.count;
    const timed = slice.filter(w => w && Number.isFinite(w.start) && Number.isFinite(w.end) && w.end > w.start);
    matched += timed.length;
    if (!timed.length) continue; // the cue keeps any timings it already had
    const words = attachWords(g.cue, timed).words;
    if (words) patches.push({ cue: g.cue, words });
  }
  if (!patches.length) {
    // zero aligned words: the file parsed but matched nothing - say what to
    // check instead of leaving the creator guessing (Sprint 34, task-70).
    toast(t('subs.wordimport.nomatch') + ' ' + t('subs.wordimport.nomatch.hint'), 'warn', 8000);
    return;
  }
  pushHistory(); // ONE undo step for the whole import
  for (const pt of patches) pt.cue.words = pt.words;
  emit('change');
  renderSubs();
  const notes = [];
  const unmatched = allTokens.length - matched;
  if (unmatched > 0) notes.push(unmatched === 1 ? t('subs.wordimport.note.unmatched.one', { n: unmatched }) : t('subs.wordimport.note.unmatched.many', { n: unmatched }));
  const unused = parsed.length - matched;
  if (unused > 0) notes.push(unused === 1 ? t('subs.wordimport.note.unused.one', { n: unused }) : t('subs.wordimport.note.unused.many', { n: unused }));
  toast(t('subs.wordimport.done', { n: patches.length, total: cues.length }) + (notes.length ? ' · ' + notes.join(' · ') : ''), notes.length ? 'info' : 'good', 5200);
  setStatus(patches.length === 1 ? t('subs.wordimport.status.one', { n: patches.length }) : t('subs.wordimport.status.many', { n: patches.length }));
}

// ⬇ Export: download the whole cue list as .srt or .vtt (format chosen by the
// select beside the button). Both generators sort by start, clamp times and
// strip control chars; *emphasis* markup is preserved verbatim.
// S30-B (task-66): the SRT path rides cuesToSrtProfiled - every cue line is
// re-wrapped at the selected profile's per-script limit (breakCjkLine, kinsoku
// enforced) and engine warnings (unknown profile id) land on the array we
// surface as a toast.
// S41 (task-80 item 4): the VTT path rides cuesToVttProfiled - the S30-A-era
// "VTT players reflow lines client-side" stance is superseded: the deliverable
// spec is a per-platform subtitle FILE, and a platform that specifies line
// limits gets them whether the player reflows or not. Same warnings channel
// (unknown profile id -> toast), same profile as the SRT path. Burned-in
// caption wrapping already routes through project.subtitleProfile inside
// exporter.js - the Captions-tab profile hint explains that to the user.
function exportCaptions() {
  const cues = state.project.subtitles;
  if (!cues.length) { toast(t('subs.export.none'), 'warn'); return; }
  const fmtEl = $('sub-export-fmt');
  const fmt = fmtEl && fmtEl.value === 'vtt' ? 'vtt' : 'srt';
  const warnings = [];
  const text = fmt === 'vtt'
    ? cuesToVttProfiled(cues, state.project.subtitleProfile, warnings)
    : cuesToSrtProfiled(cues, state.project.subtitleProfile, warnings);
  const name = (state.project.name || 'captions').replace(/[\\/:*?"<>|]+/g, '-') + '.' + fmt;
  download(name, text);
  const written = cues.filter(c => String(c.text || '').trim()).length;
  toast(written === 1 ? t('subs.export.done.one', { n: written, fmt: fmt.toUpperCase() }) : t('subs.export.done.many', { n: written, fmt: fmt.toUpperCase() }), 'good');
  if (warnings.length) toast(t('subs.export.warnings', { list: warnings.join(' · ') }), 'warn', 5200);
  setStatus(t('subs.export.status', { name }));
}

// Sprint 34 (task-70): 🎙 Prepare audio for ASR. The NO-model-bundled
// stance: NovaCut never transcribes - it hands the creator a clean 48 kHz
// mono wav of the project's speech audio (the same findSpeechClip priority
// the ⏱ auto-time flow uses: voice-role tracks first) and the toast carries
// the next step: run the local ASR (e.g. whisper) on the file, then import
// the result via ⬆ Word timings. The wav lands in userData/asr (the
// sfx/tts confinement rule) through the media:exportAudio IPC and is NOT
// imported into the project - it is a hand-off file, not timeline media.
async function prepareAsrAudio() {
  if (!window.api || typeof window.api.exportAudio !== 'function') {
    toast(t('subs.asr.unavailable'), 'warn', 4600);
    return;
  }
  const found = findSpeechClip(0, Math.max(timelineDuration(), 1));
  if (!found) { toast(t('subs.asr.noaudio'), 'warn', 5200); return; }
  const media = found.media;
  setStatus(t('subs.asr.status'));
  try {
    const ud = await window.api.userData();
    if (!ud) throw new Error('the app data folder is unavailable');
    // stable name per source media: re-exporting overwrites (-y in main.js)
    const safe = (String(media.name || 'audio').replace(/[\\/:*?"<>|]+/g, '-').replace(/\.[^.]+$/, '').trim().slice(0, 60)) || 'audio';
    const outPath = ud + '\\asr\\' + 'asr-' + safe + '.wav';
    const res = await window.api.exportAudio(media.path, outPath);
    const savedName = res && res.outPath ? String(res.outPath).split(/[\\/]/).pop() : outPath.split(/[\\/]/).pop();
    toast(t('subs.asr.saved', { name: savedName }), 'good', 4600);
    // the documented next step stays on screen long enough to act on
    toast(t('subs.asr.next'), 'info', 10000);
    setStatus(t('subs.asr.done'));
    // convenience: show the file in its folder (never fatal)
    if (res && res.outPath && window.api.reveal) {
      try { await window.api.reveal(res.outPath); } catch (e) { /* convenience only */ }
    }
  } catch (e) {
    toast(t('subs.asr.fail', { message: e.message }), 'bad', 6000);
    setStatus(t('subs.asr.failstatus'));
  }
}

// Sprint 34 (task-70): 📄 Chapters & description - the upload-metadata
// shortcut for the weekly grind. The markers already on the timeline become
// the chapter list (uploadmeta.js chaptersFromProject: sorted, mm:ss /
// hh:mm:ss) and the description skeleton (descriptionSkeleton: title +
// chapters block + handle/link placeholders + tags slot + the 🤝 sponsor
// disclaimer when a sponsor block was inserted) downloads through the house
// text path (util.js download(), the same route as ⬇ Export). Markdown by
// default; the CLI mirrors the surface with `chapters --format md|txt`.
function exportChaptersDescription() {
  const project = state.project;
  const chapters = chaptersFromProject(project);
  const description = descriptionSkeleton(project, { chapters: true, format: 'md' });
  const name = (project.name || 'upload').replace(/[\\/:*?"<>|]+/g, '-') + '.md';
  download(name, description);
  toast(chapters.length === 1
    ? t('subs.chapters.done.one', { n: chapters.length })
    : t('subs.chapters.done.many', { n: chapters.length }), 'good');
  if (!chapters.length) toast(t('subs.chapters.none'), 'warn', 5200);
  setStatus(t('subs.chapters.status', { name }));
}

function wireSubsUI() {
  $('tab-media').addEventListener('click', () => switchTab('media'));
  $('tab-subs').addEventListener('click', () => switchTab('subs'));
  $('tab-project').addEventListener('click', () => switchTab('project'));
  $('btn-subs-add').addEventListener('click', () => {
    addSubtitleCue({ start: state.playhead, end: state.playhead + 3, text: 'New caption' });
    renderSubs();
    setStatus(t('subs.cue.added'));
  });
  $('btn-subs-import').addEventListener('click', importSubtitles);
  $('btn-subs-split').addEventListener('click', splitLongCues);
  $('btn-subs-punchy').addEventListener('click', splitCuesPunchy);
  $('btn-subs-autotime').addEventListener('click', () => { timeAllCues(); });
  $('btn-subs-wordimport').addEventListener('click', () => { importWordTimings(); });
  $('btn-subs-export').addEventListener('click', exportCaptions);
  // Sprint 34 (task-70): ASR audio hand-off + chapters/description export
  $('btn-subs-asr').addEventListener('click', () => { prepareAsrAudio(); });
  $('btn-subs-chapters').addEventListener('click', () => { exportChaptersDescription(); });
  $('sub-on').addEventListener('change', e => setSubtitleStyle({ on: e.target.checked }));
  $('sub-bg').addEventListener('change', e => setSubtitleStyle({ bg: e.target.checked }));
  $('sub-outline').addEventListener('change', e => setSubtitleStyle({ outline: e.target.checked }));
  $('sub-upper').addEventListener('change', e => setSubtitleStyle({ uppercase: e.target.checked }));
  $('sub-size').addEventListener('change', e => setSubtitleStyle({ size: clamp(parseInt(e.target.value) || 48, 8, 400) }));
  $('sub-bottom').addEventListener('change', e => setSubtitleStyle({ bottom: clamp(parseInt(e.target.value) || 60, 0, 4000) }));
  // 'change' (not 'input'): the picker fires 'input' on every drag step and
  // setSubtitleStyle() pushes history each time — one undo entry per gesture.
  $('sub-color').addEventListener('change', e => setSubtitleStyle({ color: e.target.value }));
  $('sub-bgcolor').addEventListener('change', e => setSubtitleStyle({ bgColor: e.target.value }));
  $('sub-anim').addEventListener('change', e => setSubtitleStyle({ animation: e.target.value }));
}

// ---------- studio tab ----------
function renderPresetGrid(host, onPick) {
  if (!host) return;
  host.innerHTML = '';
  const activeId = state.project.preset;
  for (const p of PROJECT_PRESETS) {
    const b = document.createElement('button');
    b.className = 'preset-btn' + (activeId === p.id ? ' active' : '');
    const b1 = document.createElement('b');
    b1.textContent = `${p.emoji} ${dataLabel('preset', p.id, 'label', p.label)}`;
    const b2 = document.createElement('span');
    b2.textContent = `${p.aspect} · ${p.width}×${p.height}`;
    b.append(b1, b2);
    b.title = dataLabel('preset', p.id, 'blurb', p.blurb);
    b.addEventListener('click', () => onPick(p));
    host.appendChild(b);
  }
}

function renderStudio() {
  const p = state.project;
  if (!p) return;
  const preset = getPreset(p.preset);
  $('fmt-big').textContent = aspectLabel(p.width, p.height);
  $('fmt-sub').textContent = `${preset ? dataLabel('preset', preset.id, 'label', preset.label) + ' · ' : ''}${p.width}×${p.height} · ${Math.round(p.fps)} fps`;
  renderPresetGrid($('preset-grid'), (pr) => {
    setProjectPreset(pr);
    toast(t('studio.format.applied', { label: dataLabel('preset', pr.id, 'label', pr.label), aspect: pr.aspect }), 'good');
  });
  $('proj-w').value = p.width;
  $('proj-h').value = p.height;
  $('proj-fps').value = Math.round(p.fps);

  const brand = p.brand || {};
  $('brand-on').checked = !!brand.on;
  $('brand-corner').value = brand.corner || 'br';
  $('brand-scale').value = brand.scale == null ? 0.16 : brand.scale;
  $('brand-margin').value = brand.margin == null ? 48 : brand.margin;
  $('brand-opacity').value = brand.opacity == null ? 0.9 : brand.opacity;
  renderBrandPicker();

  const mix = p.mix || {};
  $('mix-ducking').checked = !!mix.ducking;
  $('mix-loudnorm').checked = !!mix.loudnorm;
  $('mix-noise').checked = !!mix.noiseRemove;
  $('mix-music').value = mix.musicVolume == null ? 1 : mix.musicVolume;
  $('mix-voice').value = mix.voiceVolume == null ? 1 : mix.voiceVolume;
  $('mix-voice-preset').value = mix.voicePreset || 'none';
  updatePresetHint();

  renderBeatsInfo();
  updateFormatChip();
}

// Sprint 5: one-line explainer under the voice-preset select, kept in sync
// with the exporter's fixed chains (VOICE_PRESET_FILTERS in exporter.js).
// S26-B: key-driven (the house t() contract) - the hints resolve at render
// time in updatePresetHint().
const VOICE_PRESET_HINTS = {
  podcast: 'studio.voicepreset.hint.podcast',
  punchy: 'studio.voicepreset.hint.punchy',
  asmr: 'studio.voicepreset.hint.asmr'
};
function updatePresetHint() {
  const el = $('mix-preset-hint');
  if (!el) return;
  const v = state.project.mix ? state.project.mix.voicePreset : null;
  el.textContent = v && VOICE_PRESET_HINTS[v]
    ? t(VOICE_PRESET_HINTS[v])
    : t('studio.voicepreset.hint');
}

function renderBrandPicker() {
  const sel = $('brand-pick');
  if (!sel) return;
  const current = state.project.brand ? state.project.brand.mediaId : null;
  sel.innerHTML = '';
  const none = document.createElement('option');
  none.value = '';
  none.textContent = t('studio.brand.logo.placeholder');
  sel.appendChild(none);
  const images = state.project.media.filter(m => m.kind === 'image');
  for (const m of images) {
    const o = document.createElement('option');
    o.value = m.id;
    o.textContent = m.name;
    sel.appendChild(o);
  }
  sel.value = images.some(m => m.id === current) ? current : '';
  if (!images.length) {
    none.textContent = t('studio.brand.logo.empty');
  }
}

function useAsBrand(media) {
  if (media.kind !== 'image') { toast(t('studio.brand.pickimage'), 'warn'); return; }
  setBrand({ mediaId: media.id, on: true });
  renderStudio();
  toast(t('studio.brand.set', { name: media.name }), 'good');
}

function updateFormatChip() {
  const p = state.project;
  const preset = getPreset(p.preset);
  const chip = $('btn-format');
  if (chip) chip.textContent = `${aspectLabel(p.width, p.height)} · ${preset ? dataLabel('preset', preset.id, 'label', preset.label) : t('studio.format.custom')}`;
}

function renderBeatsInfo() {
  const el = $('beats-info');
  if (!el) return;
  const info = state.beats;
  const cached = state.project.beats;
  const bpm = info ? info.bpm : (cached ? cached.bpm : 0);
  const count = info ? (info.beats || []).length : (cached ? (cached.times || []).length : 0);
  const mediaId = state.beatSource || (cached && cached.mediaId);
  const media = mediaId ? getMedia(mediaId) : null;
  if (count > 1) {
    el.innerHTML = '';
    const b = document.createElement('b');
    b.textContent = bpm ? `${bpm} BPM` : t('studio.beats.grid');
    el.append(b, document.createTextNode(t('studio.beats.count', { n: count }) + (media ? ` · ${media.name}` : '')));
    if (info && info.reason) el.append(document.createTextNode(` · ${info.reason}`));
  } else {
    el.textContent = t('studio.beats.info');
  }
  const grid = $('chk-beats');
  if (grid) grid.checked = !!state.showBeats;
  const btn = $('btn-beat-grid');
  if (btn) btn.classList.toggle('active', !!state.showBeats);
}

async function analyseBeats() {
  const music = state.project.media.find(m => m.kind === 'audio');
  if (!music) { toast(t('studio.beats.nomusic'), 'warn'); return; }
  setStatus(t('studio.beats.status'));
  try {
    const res = await fetch(mediaUrl(music));
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const buf = await res.arrayBuffer();
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) throw new Error('AudioContext unavailable');
    const ac = new AC();
    try {
      const audio = await ac.decodeAudioData(buf.slice(0));
      const ch = Math.max(1, audio.numberOfChannels);
      const mono = new Float32Array(audio.length);
      for (let c = 0; c < ch; c++) {
        const data = audio.getChannelData(c);
        for (let i = 0; i < data.length; i++) mono[i] += data[i] / ch;
      }
      const analysis = detectBeats(mono, audio.sampleRate);
      setBeats(analysis, music.id);
      toggleBeatGrid(true);
      renderBeatsInfo();
      toast(analysis.bpm ? t('studio.beats.found', { bpm: analysis.bpm }) : t('studio.beats.finished'), 'good');
      setStatus(t('studio.beats.result', { bpm: analysis.bpm || '?', n: (analysis.beats || []).length }));
    } finally {
      // always release the context: leaked contexts accumulate and Chromium
      // eventually refuses to create new ones after repeated failures
      try { await ac.close(); } catch (e) { /* already closed */ }
    }
  } catch (e) {
    toast(t('studio.beats.failtoast', { message: e.message }), 'bad', 5000);
    setStatus(t('studio.beats.failstatus'));
  }
}

function wireStudio() {
  renderPresetGrid($('preset-grid'), (p) => { setProjectPreset(p); toast(t('studio.format.label', { label: p.label }), 'good'); });
  $('btn-apply-size').addEventListener('click', () => {
    const w = parseInt($('proj-w').value), h = parseInt($('proj-h').value), fps = parseFloat($('proj-fps').value);
    if (!(w > 1) || !(h > 1)) { toast(t('studio.format.invalidsize'), 'warn'); return; }
    setProjectFormat(w, h, fps);
    toast(t('studio.format.set', { w, h }), 'good');
  });

  $('brand-on').addEventListener('change', (e) => {
    const id = $('brand-pick').value || state.project.brand.mediaId;
    if (e.target.checked && !id) { e.target.checked = false; toast(t('studio.brand.needlogo'), 'warn'); return; }
    setBrand({ on: e.target.checked, mediaId: id || null });
  });
  $('brand-pick').addEventListener('change', (e) => {
    const id = e.target.value;
    setBrand({ mediaId: id || null, on: !!id });
    renderStudio();
    if (id) toast(t('studio.brand.updated'), 'good', 1800);
  });
  $('brand-corner').addEventListener('change', (e) => setBrand({ corner: e.target.value }));
  const brandSlider = (id, key, scale = 1) => {
    const el = $(id);
    let gesture = false;
    el.addEventListener('pointerdown', () => { gesture = false; });
    el.addEventListener('input', () => {
      const v = parseFloat(el.value) * scale;
      if (!Number.isFinite(v)) return;
      if (!gesture) { pushHistory(); gesture = true; }
      setBrand({ [key]: v }, false);
    });
    el.addEventListener('change', () => { gesture = false; });
  };
  brandSlider('brand-scale', 'scale');
  brandSlider('brand-opacity', 'opacity');
  $('brand-margin').addEventListener('change', (e) => setBrand({ margin: clamp(parseInt(e.target.value) || 0, 0, 2000) }));

  $('mix-ducking').addEventListener('change', e => { setMix({ ducking: e.target.checked }); toast(e.target.checked ? t('studio.ducking.on') : t('studio.ducking.off'), 'info', 2200); });
  $('mix-loudnorm').addEventListener('change', e => setMix({ loudnorm: e.target.checked }));
  $('mix-noise').addEventListener('change', e => {
    setMix({ noiseRemove: e.target.checked });
    toast(e.target.checked ? t('studio.noise.on') : t('studio.noise.off'), 'info', 2200);
  });
  $('mix-voice-preset').addEventListener('change', e => {
    const v = e.target.value;
    setMix({ voicePreset: v === 'none' ? null : v });
    updatePresetHint();
    if (v !== 'none') toast(t('studio.voicepreset.applied', { v }), 'info', 2600);
  });
  const mixSlider = (id, key) => {
    const el = $(id);
    let gesture = false;
    el.addEventListener('pointerdown', () => { gesture = false; });
    el.addEventListener('input', () => {
      const v = parseFloat(el.value);
      if (!Number.isFinite(v)) return;
      if (!gesture) { pushHistory(); gesture = true; }
      setMix({ [key]: v }, false);
    });
    el.addEventListener('change', () => { gesture = false; });
  };
  mixSlider('mix-music', 'musicVolume');
  mixSlider('mix-voice', 'voiceVolume');

  $('btn-beats').addEventListener('click', analyseBeats);
  $('btn-beat-grid').addEventListener('click', () => { toggleBeatGrid(); renderBeatsInfo(); });
  $('btn-montage3').addEventListener('click', openMontage);
  $('btn-card3').addEventListener('click', openCardModal);
  $('btn-frame').addEventListener('click', saveFrame);
  $('btn-batch').addEventListener('click', () => openExportModal(true));
}

// ---------- voiceover recording ----------
let recorder = null, recChunks = [], recStream = null, recTimerInt = null;

async function toggleRecord() {
  const btn = $('btn-record');
  if (recorder && recorder.state === 'recording') {
    recorder.stop();
    return;
  }
  try {
    recStream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (e) {
    toast(t('rec.micfail', { message: e.message }), 'bad');
    return;
  }
  recChunks = [];
  const mime = (window.MediaRecorder && MediaRecorder.isTypeSupported('audio/webm;codecs=opus')) ? 'audio/webm;codecs=opus' : '';
  try {
    recorder = new MediaRecorder(recStream, mime ? { mimeType: mime } : undefined);
  } catch (e) {
    if (recStream) {
      recStream.getTracks().forEach(t => t.stop());
      recStream = null;
    }
    toast(t('rec.unsupported', { message: e.message }), 'bad');
    return;
  }
  recorder.ondataavailable = (e) => { if (e.data && e.data.size) recChunks.push(e.data); };
  recorder.onstop = async () => {
    clearInterval(recTimerInt);
    btn.classList.remove('recording');
    btn.textContent = t('transport.record');
    if (recStream) recStream.getTracks().forEach(t => t.stop());
    const mt = recorder.mimeType || 'audio/webm';
    const blob = new Blob(recChunks, { type: mt });
    const buf = await blob.arrayBuffer();
    const ext = mt.includes('mp4') ? 'mp4' : 'webm';
    recorder = null;
    try {
      const p = await window.api.saveRecording(buf, ext);
      const [m] = await importMedia([p]);
      renderMediaBin();
      if (m) {
        let at = state.project.tracks.find(t => t.kind === 'audio' && t.role === 'voice' && !t.locked);
        if (!at) {
          at = state.project.tracks.find(t => t.kind === 'audio' && !t.locked);
          if (at) setTrackRole(at.id, 'voice');
        }
        if (!at) {
          at = addTrack('audio');
          setTrackRole(at.id, 'voice');
        }
        let end = 0;
        for (const c of at.clips) end = Math.max(end, clipEnd(c));
        addClipToTrack(at.id, m.id, end);
        toast(t('rec.added', { name: at.name }), 'good');
      }
    } catch (e) {
      toast(t('rec.savefail', { message: e.message }), 'bad');
    }
  };
  recorder.start();
  btn.classList.add('recording');
  const t0 = Date.now();
  recTimerInt = setInterval(() => {
    const s = Math.floor((Date.now() - t0) / 1000);
    btn.textContent = `● ${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  }, 250);
  setStatus(t('rec.status'));
}

// ---------- Voice Kit: 🗣 Narrate (Sprint 12B) ----------
// Text-to-speech narration via the Windows SAPI engine (main.js tts:voices /
// tts:speak; renderer/js/ttspipeline.js holds the shared script builders the
// CLI uses). The generated wav lands in userData/tts (the same confinement
// rule as the SFX library in userData/sfx) and is imported + placed like any
// media. Text rules come from renderer/js/tts.js (the engine mirror).

function ttsCharCount() {
  const el = $('tts-text');
  const count = $('tts-count');
  if (!el || !count) return;
  const n = [...el.value].length; // code points, not UTF-16 units (emoji-safe)
  count.textContent = `${n} / ${TTS_MAX_CHARS}`;
  count.classList.toggle('over', n > TTS_MAX_CHARS);
}

async function loadTtsVoices() {
  const sel = $('tts-voice');
  const status = $('tts-voice-status');
  if (!sel || !status) return;
  const keep = sel.value;
  sel.innerHTML = '';
  if (!window.api || typeof window.api.ttsVoices !== 'function') {
    status.textContent = t('tts.voices.unavailable');
    return;
  }
  try {
    const res = await window.api.ttsVoices();
    const voices = (res && Array.isArray(res.voices)) ? res.voices : [];
    if (!voices.length) {
      status.textContent = t('tts.voices.none');
      return;
    }
    for (const v of voices) {
      const opt = document.createElement('option');
      opt.value = v.name;
      const bits = [v.gender, v.culture].filter(Boolean).join(', ');
      opt.textContent = bits ? `${v.name} — ${bits}` : v.name;
      sel.appendChild(opt);
    }
    if (keep && voices.some(v => v.name === keep)) sel.value = keep;
    status.textContent = voices.length === 1 ? t('tts.voices.count.one', { n: voices.length }) : t('tts.voices.count.many', { n: voices.length });
  } catch (e) {
    status.textContent = t('tts.voices.listfail', { message: e.message });
  }
}

function openTtsModal() {
  const rate = $('tts-rate'), pitch = $('tts-pitch');
  if (rate) { rate.value = '0'; $('tts-rate-val').textContent = '0'; }
  if (pitch) { pitch.value = '0'; $('tts-pitch-val').textContent = '0'; }
  ttsCharCount();
  $('tts-modal').classList.remove('hidden');
  $('tts-text').focus();
  loadTtsVoices(); // refresh the voice list on every open
}

async function generateNarration(btn) {
  if (btn.disabled) return;
  const textEl = $('tts-text');
  const clean = sanitizeTtsText(textEl.value);
  if (!clean.text) {
    toast(t('tts.needtext'), 'warn', 2600);
    return;
  }
  btn.disabled = true;
  const label = btn.textContent;
  btn.textContent = t('tts.generating');
  setStatus(t('tts.status'));
  try {
    const ud = await window.api.userData();
    if (!ud) throw new Error('the app data folder is unavailable');
    // forward slashes everywhere: main.js confines the output to userData/tts
    const outPath = ud.replace(/\\/g, '/') + '/tts/tts-' + Date.now() + '.wav';
    const sel = $('tts-voice');
    const voice = (sel && sel.value) ? sel.value : undefined; // '' = default voice
    const res = await window.api.ttsSpeak({
      text: clean.text,
      voice,
      rate: clampRate(Number($('tts-rate').value)),
      pitch: clampPitch(Number($('tts-pitch').value)),
      outPath
    });
    for (const w of (clean.warnings || [])) toast(w, 'warn', 4200);
    let [m] = await importMedia([res.outPath]);
    if (!m) {
      // already imported from an earlier run: find it by normalised path
      const norm = (p) => String(p || '').replace(/[\\/]+/g, '/').toLowerCase();
      m = state.project.media.find(x => norm(x.path) === norm(res.outPath));
    }
    if (!m) throw new Error('the generated narration could not be imported');
    // placement mirrors the voiceover recording flow exactly: prefer a
    // voice-role audio track, repurpose an unlocked audio track, else create
    // one (so ducking/voice presets find it).
    let at = state.project.tracks.find(t => t.kind === 'audio' && t.role === 'voice' && !t.locked);
    if (!at) {
      at = state.project.tracks.find(t => t.kind === 'audio' && !t.locked);
      if (at) setTrackRole(at.id, 'voice');
    }
    if (!at) {
      at = addTrack('audio');
      setTrackRole(at.id, 'voice');
    }
    addClipToTrack(at.id, m.id, state.playhead);
    renderMediaBin();
    $('tts-modal').classList.add('hidden');
    toast(t('tts.added', { name: at.name }), 'good');
    for (const w of ((res && res.warnings) || [])) toast(w, 'warn', 4600);
    setStatus(t('tts.done', { name: at.name }));
  } catch (e) {
    // never leave a phantom clip: the import+placement above only runs after
    // a successful ttsSpeak, so a failure here means nothing touched the timeline.
    toast(t('tts.failtoast', { message: e.message }), 'bad');
    setStatus(t('tts.failstatus'));
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
}

function wireTts() {
  $('btn-tts').addEventListener('click', openTtsModal);
  $('tts-close').addEventListener('click', () => $('tts-modal').classList.add('hidden'));
  $('tts-cancel').addEventListener('click', () => $('tts-modal').classList.add('hidden'));
  $('tts-text').addEventListener('input', ttsCharCount);
  const slider = (id, valId) => {
    $(id).addEventListener('input', () => { $(valId).textContent = $(id).value; });
  };
  slider('tts-rate', 'tts-rate-val');
  slider('tts-pitch', 'tts-pitch-val');
  $('tts-generate').addEventListener('click', (e) => { generateNarration(e.currentTarget); });
}

// ---------- SFX library (Sprint 5, Audio Polish Kit) ----------
// Effects are synthesised by main.js ('sfx:generate' mirrors renderer/js/sfx.js);
// the generated wav lands in userData/sfx (the same confinement rule as the
// voiceover recordings in userData/recordings) and is imported like any media.
function openSfxModal() {
  const host = $('sfx-list');
  if (!host) return;
  host.innerHTML = '';
  for (const e of listSfx()) {
    const row = document.createElement('div');
    row.className = 'sfx-row';
    const info = document.createElement('div');
    info.className = 'sfx-info';
    const head = document.createElement('div');
    head.className = 'sfx-head';
    head.textContent = dataLabel('sfx', e.id, null, e.name);
    const dur = document.createElement('span');
    dur.className = 'sfx-dur';
    // SFX are sub-2s: fmtDur's mm:ss would just read "00:00", so label in seconds
    dur.textContent = Number.isFinite(e.duration)
      ? (e.duration < 1 ? e.duration.toFixed(2) : e.duration.toFixed(1)) + 's'
      : '';
    head.appendChild(dur);
    const desc = document.createElement('div');
    desc.className = 'sfx-desc';
    desc.textContent = e.description;
    info.append(head, desc);
    const btn = document.createElement('button');
    btn.className = 'mini pill';
    btn.textContent = t('sfx.generate');
    btn.title = t('sfx.gen.title', { name: dataLabel('sfx', e.id, null, e.name) });
    btn.addEventListener('click', () => generateSfx(e, btn));
    row.append(info, btn);
    host.appendChild(row);
  }
  $('sfx-modal').classList.remove('hidden');
}

async function generateSfx(entry, btn) {
  if (btn.disabled) return;
  btn.disabled = true;
  const label = btn.textContent;
  btn.textContent = t('sfx.generating');
  setStatus(t('sfx.status', { name: dataLabel('sfx', entry.id, null, entry.name) }));
  try {
    const ud = await window.api.userData();
    if (!ud) throw new Error('the app data folder is unavailable');
    // stable per-effect name: re-generating overwrites the wav (-y in main.js)
    // and re-plants a fresh clip, keeping the media bin tidy.
    const outPath = ud + '\\sfx\\' + 'sfx-' + entry.id + '.wav';
    const res = await window.api.sfxGenerate(entry.id, outPath);
    let [m] = await importMedia([res.outPath]);
    if (!m) {
      // already imported from an earlier generate: find it by normalised path
      const norm = (p) => String(p || '').replace(/[\\/]+/g, '/').toLowerCase();
      m = state.project.media.find(x => norm(x.path) === norm(res.outPath));
    }
    if (!m) throw new Error('the generated file could not be imported');
    let at = state.project.tracks.find(t => t.kind === 'audio' && t.role === 'sfx' && !t.locked);
    if (!at) {
      at = addTrack('audio');
      setTrackRole(at.id, 'sfx');
    }
    addClipToTrack(at.id, m.id, state.playhead);
    renderMediaBin();
    toast(t('sfx.added', { name: dataLabel('sfx', entry.id, null, entry.name), track: at.name }), 'good');
    setStatus(t('sfx.synthesised', { name: dataLabel('sfx', entry.id, null, entry.name), sec: (res.seconds || entry.duration).toFixed(2) }));
  } catch (e) {
    toast(t('sfx.failtoast', { message: e.message }), 'bad');
    setStatus(t('sfx.failstatus'));
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
}

function wireSfx() {
  $('btn-sfx').addEventListener('click', openSfxModal);
  $('sfx-close').addEventListener('click', () => $('sfx-modal').classList.add('hidden'));
  $('sfx-done').addEventListener('click', () => $('sfx-modal').classList.add('hidden'));
}

// ---------- project files ----------
async function readSession() {
  try {
    return (await window.api.sessionGet()) || { recent: [], autosave: null };
  } catch (e) {
    return { recent: [], autosave: null };
  }
}

async function rememberProject() {
  if (!state.currentFile) return;
  try {
    const session = await readSession();
    const recent = [
      {
        path: state.currentFile,
        name: state.project.name,
        at: Date.now(),
        width: state.project.width,
        height: state.project.height,
        duration: timelineDuration()
      },
      ...(session.recent || []).filter(r => r.path !== state.currentFile)
    ].slice(0, 8);
    await window.api.sessionSet({ recent });
  } catch (e) { /* session bookkeeping is best-effort */ }
  // Sprint 49 (task-87): the S49 recent-projects list rides the ui-prefs
  // file, NOT the session slot above (decision + rationale documented at the
  // S49 block below). rememberProject is the single bookkeeping call site -
  // openProjectPath AND doSave both call it, so the list records on every
  // open AND every save. Best-effort: the list must never break the app.
  await rememberRecentProject();
}

// ---------- Sprint 49 (task-87): recent-projects list + quick switcher ----------
// STATE HOME (decision, documented): the recent list lives in the house
// ui-prefs file (userData/ui-prefs.json, key 'recentProjects') via
// readUiPrefs/writeUiPrefs - NOT in store.js and NOT in the session slot.
// Rationale: (1) ui-prefs is the established house pattern for app-level
// persistence OUTSIDE the project file (locale, tourDone, smart albums,
// export queue, crash toggle, publish presets, shortcut overrides all ride
// it) - a recent list is exactly that class of data; (2) store.js is the
// PROJECT/session state module (project, selection, playhead, caches) - a
// cross-project list does not belong in it, and keeping it out avoids a
// store.js slice + store-test surface for pure bookkeeping; (3) the session
// slot (main.js session:set) whitelists recent/autosave with the legacy
// cap-8 shape rememberProject still writes - the S49 list (cap 12, dedupe,
// junk-tolerant) is a NEW consumer, so it gets its own ui-prefs key and the
// legacy session list is left untouched for compatibility.
// The legacy session.recent list (rememberProject above, cap 8) still exists;
// the S49 list is the single source for BOTH the welcome-screen list and the
// toolbar switcher below.
const RECENT_PROJECTS_MAX = 12; // cap ~12 (task-87 spec)

// Dedupe key: the "resolved path" equivalent available in the renderer.
// main.js/preload.js expose no realpath IPC and neither file is in scope, so
// the closest faithful key is a normalized path: separators unified to '/',
// trimmed, CASE-FOLDED (Windows paths are case-insensitive, so folding is
// correct there; on a POSIX box two files differing only in case could
// collapse into one entry - accepted, documented trade-off).
function recentPathKey(p) {
  return String(p).trim().replace(/\\/g, '/').toLowerCase();
}

// Junk-tolerant read: a missing/corrupt prefs file, a non-array value,
// junk entries (non-objects, empty/non-string paths) and junk timestamps
// (coerced to 0, sorted last) all degrade to a usable list instead of
// throwing. Sorted newest-first, capped at RECENT_PROJECTS_MAX.
async function readRecentProjects() {
  let raw = null;
  try { raw = (await readUiPrefs()).recentProjects; } catch (e) { raw = null; }
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    if (typeof item.path !== 'string' || !item.path.trim()) continue;
    const key = recentPathKey(item.path);
    if (seen.has(key)) continue; // first occurrence wins (list is newest-first)
    seen.add(key);
    const at = Number.isFinite(Number(item.at)) ? Number(item.at) : 0;
    out.push({ path: item.path, name: typeof item.name === 'string' ? item.name : '', at });
  }
  out.sort((a, b) => b.at - a.at);
  return out.slice(0, RECENT_PROJECTS_MAX);
}

// Record the CURRENT project (called from rememberProject, so every save and
// every open lands here). Dedupe by resolved path keeps the newest entry;
// the list never exceeds the cap.
async function rememberRecentProject() {
  if (!state.currentFile) return;
  try {
    const list = await readRecentProjects();
    const key = recentPathKey(state.currentFile);
    const entry = { path: state.currentFile, name: state.project.name, at: Date.now() };
    const next = [entry, ...list.filter(r => recentPathKey(r.path) !== key)]
      .slice(0, RECENT_PROJECTS_MAX);
    await writeUiPrefs({ recentProjects: next });
  } catch (e) { /* the recent list must never break the app */ }
}

// The quick-open entry point: EVERY recent-list click (welcome screen list +
// toolbar switcher) rides this. The dirty-project question is answered
// IN-APP (the S48 house-modal pattern - the S41/S47/S48 lesson: native
// dialogs block under automation, and a confirm nobody can answer corrupts
// the flow). 'save' = the EXISTING doSave flow (a cancelled save dialog or a
// failed write keeps the project in place - doSave returns false); 'discard'
// switches immediately; 'cancel'/Esc/✕ leaves everything untouched. NO
// native confirm anywhere on this path.
async function openRecentProject(p) {
  if (typeof p !== 'string' || !p.trim()) return false;
  if (state.dirty) {
    const decision = await openRecentSwitchGuard();
    if (decision === 'cancel') return false;
    if (decision === 'save' && !(await doSave())) return false;
  }
  const ok = await openProjectPath(p);
  if (ok && state.welcomeOpen) closeWelcome();
  return ok;
}

// ---------- Sprint 49 (task-87): the unsaved-changes switch guard dialog ----------
// The S47 #ovd-confirm-modal / S48 #sample-confirm-modal pattern: a
// runtime-built house modal (role=dialog + aria-modal, S19-B focus adoption
// via the boot() build order, Esc cancels via the root keydown + the wireKeys
// sweep close, cancel takes the opening focus). THREE decisions instead of
// two: save & switch / discard & switch / cancel. The decision resolves ONCE
// per open; a second openRecentSwitchGuard call while the dialog is pending
// JOINS the same promise (the S41/S48 coalescing stance) - it never stacks.
let recentSwitchDlg = null;     // { root, title, text, saveBtn, discardBtn, cancelBtn, closeBtn }
let recentSwitchPromise = null; // the pending decision ('save' | 'discard' | 'cancel')
let recentSwitchSettle = null;  // (decision) => void - the one settle per open

function buildRecentSwitchGuardDialog() {
  const root = document.createElement('div');
  root.id = 'recent-switch-modal';
  root.className = 'modal hidden';
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');

  const box = document.createElement('div');
  box.className = 'modal-box recent-guard-box';

  const titleRow = document.createElement('div');
  titleRow.className = 'modal-title';
  const title = document.createElement('span');
  title.id = 'recent-switch-title';
  const closeBtn = document.createElement('button');
  closeBtn.id = 'recent-switch-close';
  closeBtn.className = 'mini close';
  closeBtn.type = 'button';
  closeBtn.textContent = '✕';
  titleRow.append(title, closeBtn);

  // body: the unsaved-changes explanation - every line re-read from the
  // catalog on open (the BULK_ORG_COPY pattern; a locale switch is picked up
  // next time)
  const body = document.createElement('div');
  body.className = 'modal-body recent-guard-body';
  const text = document.createElement('div');
  text.className = 'recent-guard-text';
  body.append(text);

  const actions = document.createElement('div');
  actions.className = 'modal-actions';
  const cancelBtn = document.createElement('button');
  cancelBtn.id = 'recent-switch-cancel';
  cancelBtn.className = 'tbtn';
  cancelBtn.type = 'button';
  cancelBtn.setAttribute('data-autofocus', ''); // safe default: cancel takes focus
  const saveBtn = document.createElement('button');
  saveBtn.id = 'recent-switch-save';
  saveBtn.className = 'tbtn accent';
  saveBtn.type = 'button';
  const discardBtn = document.createElement('button');
  discardBtn.id = 'recent-switch-discard';
  discardBtn.className = 'tbtn';
  discardBtn.type = 'button';
  actions.append(cancelBtn, saveBtn, discardBtn);

  box.append(titleRow, body, actions);
  root.appendChild(box);
  document.body.appendChild(root);

  recentSwitchDlg = { root, title, text, saveBtn, discardBtn, cancelBtn, closeBtn };

  const settleCancel = () => { if (recentSwitchSettle) recentSwitchSettle('cancel'); };
  closeBtn.addEventListener('click', settleCancel);
  cancelBtn.addEventListener('click', settleCancel);
  saveBtn.addEventListener('click', () => { if (recentSwitchSettle) recentSwitchSettle('save'); });
  discardBtn.addEventListener('click', () => { if (recentSwitchSettle) recentSwitchSettle('discard'); });
  // Esc cancels THIS dialog (the welcome overlay / switcher popover behind
  // stays open): stopPropagation keeps the key out of the wireKeys
  // close-everything sweep (the S47/S48 precedent). Enter on the focused
  // button confirms via the native button activation.
  root.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); settleCancel(); }
  });
}

function wireRecentSwitchGuard() {
  buildRecentSwitchGuardDialog(); // BEFORE wireModalFocus() in boot() - S19-B adoption
}

// Returns Promise<'save' | 'discard' | 'cancel'>. Idempotent while pending -
// concurrent callers join the SAME decision, so the dialog never stacks.
function openRecentSwitchGuard() {
  if (recentSwitchPromise) return recentSwitchPromise;
  if (!recentSwitchDlg) return Promise.resolve('cancel'); // dialog unavailable: refuse safely
  const d = recentSwitchDlg;
  // re-read the catalog on every open: a locale switch is picked up next time
  const title = t('recent.guard.title');
  d.title.textContent = title;
  d.root.setAttribute('aria-label', title);
  d.closeBtn.setAttribute('aria-label', t('recent.guard.close.aria'));
  d.closeBtn.title = t('recent.guard.close.aria');
  d.text.textContent = t('recent.guard.text');
  d.saveBtn.textContent = t('recent.guard.save');
  d.discardBtn.textContent = t('recent.guard.discard');
  d.cancelBtn.textContent = t('recent.guard.cancel');
  d.root.classList.remove('hidden');
  recentSwitchPromise = new Promise((resolve) => {
    recentSwitchSettle = (decision) => {
      recentSwitchSettle = null;
      recentSwitchPromise = null;
      d.root.classList.add('hidden');
      resolve(decision);
    };
  });
  return recentSwitchPromise;
}

// The wireKeys sweep close (belt-and-braces; the root keydown normally
// intercepts Esc first): a sweep close counts as CANCEL (the safe default).
function closeRecentSwitchGuard() {
  if (recentSwitchSettle) recentSwitchSettle('cancel');
}

// ---------- Sprint 49 (task-87): the toolbar recent-projects switcher ----------
// Placement (decision, documented): a 🕘 Recent button in the New/Open/Save
// toolbar group (the project-file family) - NOT a new right-tools button:
// switching between projects is file bookkeeping, exactly like Open/Save, and
// the group keeps the project-name field + dirty dot company. The affordance
// is a toggle popover (the pacing-popover precedent: runtime-built, module
// ref not $(), fixed position clamped into the viewport, outside-click + Esc
// close, focus lands on the close button). The list + the click flow are
// SHARED with the welcome screen (readRecentProjects + openRecentProject).
let recentSwitcher = null;         // runtime-built popover (module ref, not $())
let recentSwitcherLoading = false; // re-entry guard: one popover at a time

function toggleRecentSwitcher() {
  if (recentSwitcher) closeRecentSwitcher();
  else void openRecentSwitcher();
}

async function openRecentSwitcher() {
  if (recentSwitcherLoading) return;
  const btn = $('btn-recent');
  if (!btn) return;
  recentSwitcherLoading = true;
  closeRecentSwitcher();
  try {
    const root = document.createElement('div');
    root.className = 'recent-switcher';
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-label', t('recent.switcher.title'));

    const head = document.createElement('div');
    head.className = 'recent-switcher-head';
    const title = document.createElement('span');
    title.className = 'recent-switcher-title';
    title.textContent = t('recent.switcher.title');
    const closeBtn = document.createElement('button');
    closeBtn.className = 'mini close';
    closeBtn.type = 'button';
    closeBtn.textContent = '✕';
    closeBtn.setAttribute('aria-label', t('recent.switcher.close.aria'));
    closeBtn.addEventListener('click', closeRecentSwitcher);
    head.append(title, closeBtn);

    const list = document.createElement('div');
    list.className = 'recent-switcher-list';
    const recent = await readRecentProjects();
    if (!recent.length) {
      const empty = document.createElement('div');
      empty.className = 'recent-empty';
      empty.textContent = t('recent.switcher.empty');
      list.appendChild(empty);
    }
    for (const item of recent) {
      const b = document.createElement('button');
      b.className = 'recent-item recent-switcher-item';
      const emoji = document.createElement('span');
      emoji.className = 'recent-emoji';
      emoji.textContent = '💾';
      const copy = document.createElement('span');
      const name = document.createElement('b');
      name.textContent = item.name || item.path;
      const meta = document.createElement('span');
      meta.textContent = item.at ? new Date(item.at).toLocaleDateString() : '';
      copy.append(name, meta);
      b.append(emoji, copy);
      b.title = item.path;
      b.addEventListener('click', () => {
        closeRecentSwitcher();
        void openRecentProject(item.path);
      });
      list.appendChild(b);
    }

    const foot = document.createElement('div');
    foot.className = 'recent-switcher-foot';
    const browse = document.createElement('button');
    browse.className = 'mini pill';
    browse.type = 'button';
    browse.textContent = t('recent.switcher.browse');
    browse.addEventListener('click', () => {
      closeRecentSwitcher();
      void doOpen(); // the existing open-project flow (file picker)
    });
    foot.appendChild(browse);

    root.append(head, list, foot);
    document.body.appendChild(root);
    // placement: below the toolbar button, right-aligned to it, clamped into
    // the viewport (the tl-tooltip / pacing-popover convention)
    const r = btn.getBoundingClientRect();
    const w = root.offsetWidth;
    root.style.top = (r.bottom + 6) + 'px';
    root.style.left = Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8)) + 'px';
    recentSwitcher = root;
    // keyboard flow (the S43/pacing-popover precedent): land on the close
    // button so Tab starts INSIDE the popover and Esc (the wireKeys sweep)
    // closes it from anywhere.
    try { closeBtn.focus({ preventScroll: true }); } catch (e) { /* never block on focus */ }
  } finally {
    recentSwitcherLoading = false;
  }
}

function closeRecentSwitcher() {
  if (recentSwitcher) { recentSwitcher.remove(); recentSwitcher = null; }
}

function wireRecentSwitcher() {
  const btn = $('btn-recent');
  if (btn) btn.addEventListener('click', toggleRecentSwitcher);
  // outside-click closes (the pacing-popover precedent); the button itself is
  // excluded so its own toggle click never double-fires
  document.addEventListener('click', (e) => {
    if (!recentSwitcher) return;
    if (recentSwitcher.contains(e.target)) return;
    if (btn && btn.contains(e.target)) return;
    closeRecentSwitcher();
  });
}

async function doSave() {
  let p = state.currentFile;
  if (!p) {
    p = await window.api.saveProjectDialog(state.project.name + '.ncproj');
    if (!p) return false;
    state.currentFile = p;
  }
  await window.api.writeProject(p, serializeProject());
  state.dirty = false;
  updateTitle();
  await rememberProject();
  await clearAutosavePointer();
  setStatus(t('proj.saved', { path: p }));
  return true;
}

async function doSaveAs() {
  const prevFile = state.currentFile;
  state.currentFile = null;
  const saved = await doSave();
  if (!saved) {
    state.currentFile = prevFile;
    updateTitle();
  }
  return saved;
}

async function doOpen() {
  if (state.dirty && !confirm(t('proj.unsaved'))) return false;
  const p = await window.api.openProjectDialog();
  if (!p) return false;
  return openProjectPath(p);
}

async function openProjectPath(p) {
  try {
    const json = await window.api.readProject(p);
    deserialize(json);
    clearSceneData(); // the scene cache is session-local to the old project's media
    clearWordAudioCache(); // decoded audio for word timing is session-local too
    clearBeatGrids(); // Sprint 38B: the beat-grid lane cache is session-local too
    clearPacing(); // Sprint 39B: the pacing session is session-local to the old project
    acbResetSession(); // Sprint 40B: the chain-builder session is session-local too
    dkResetSession(); // Sprint 62B: the ducking editor session reloads from the new project's mix
    arpResetSession(); // Sprint 63B: the repair editor session is session-local too
    mstResetSession(); // Sprint 64B: the mastering editor session is session-local too
    state.currentFile = p;
    renderMediaBin();
    renderBrandPicker();
    renderStudio();
    updateTitle();
    refreshPreviewEmpty();
    await rememberProject();
    setStatus(t('proj.opened', { path: p }));
    // S35 (task-71 item 7): a big project gets its proxies pre-generated now,
    // not on the first scrub (toggle + threshold live in maybeAutoProxy).
    void maybeAutoProxy('open');
    return true;
  } catch (e) {
    toast(t('proj.openfail', { message: e.message }), 'bad', 6000);
    return false;
  }
}

// Returns true when the new project was created, false when the unsaved-changes
// confirm was declined (Sprint 20A: loadSampleProject needs to know - the
// other callers ignore the return value, as before).
// Sprint 48 (task-86 item 2): the SAMPLE-RELOAD flow answers the same question
// in-app (the house modal - the S41/S47 lesson: native dialogs block under
// automation) BEFORE calling here and sets sampleReloadConsent; this function
// consumes that one-shot flag, suppressing the native dialog for the single
// sample-reload call. Every other caller keeps the native dialog.
let sampleReloadConsent = false; // S48: one-shot in-app consent for doNew

function doNew(preset = null) {
  const viaSample = sampleReloadConsent;
  sampleReloadConsent = false; // one-shot: THIS call consumes it either way
  if (state.dirty && !viaSample && !confirm(t('proj.unsaved'))) return false;
  newProject(preset);
  clearSceneData(); // a new project has no analyzed media yet
  clearWordAudioCache(); // a new project has no decoded audio yet
  clearBeatGrids(); // Sprint 38B: a new project has no beat grids yet
  clearPacing(); // Sprint 39B: a new project has no pacing session yet
  acbResetSession(); // Sprint 40B: a new project has no chain-builder session yet
  dkResetSession(); // Sprint 62B: a new project's ducking session reloads from the (default) mix
  arpResetSession(); // Sprint 63B: a new project has no repair session yet
  mstResetSession(); // Sprint 64B: a new project has no mastering session yet
  clearAutosavePointer(); // a new project must never offer the old autosave back
  renderMediaBin();
  renderBrandPicker();
  renderStudio();
  renderSubs();
  updateTitle();
  refreshPreviewEmpty();
  setStatus(t('proj.new'));
  return true;
}

// ---------- first-run sample project (Sprint 20A / task-46) ----------
// "Load sample project" on the start screen: a scripted, GENERATED-CONTENT-
// ONLY demo. DOCUMENTED CONTENTS (sprint report): the Shorts & Reels preset
// (1080x1920), two drawCard title cards (an 'intro' card + a 'hook' card,
// blush + mint styles) placed back-to-back on the video track through the
// house drawCard -> saveCard -> importMedia -> insertCard pipeline, and ONE
// caption cue spanning both cards (emphasis-markup demo). NO external media
// file is read or required: the cards are canvas renders written by main.js
// to userData/cards, and the probe/thumbnail passes touch only those
// generated PNGs. Everything the sample shows can be recreated by hand.
//
// S41 (task-80 item 1): RE-ENTRY GUARD - the hang is now impossible. Root
// cause of the v2.2.0 release-gate hang (double call via the dev hook): the
// first call's sample import marks the project DIRTY (importMedia ->
// addMediaInfo pushes history), so a second call reaching doNew hits the
// synchronous unsaved-changes confirm() - a modal nobody answers under
// automation - and the renderer main thread blocks forever. Even with a
// human answering, two interleaved loads corrupt the project (two newProject
// resets, duplicated cards/cues). The guard coalesces concurrent calls onto
// ONE in-flight load: a second call joins the first promise, so the
// doNew/saveCard/importMedia/insertCard flow runs exactly once and no second
// confirm() can ever open. The flag clears in finally, so a later deliberate
// call still loads fresh.
//
// S48 (task-86 item 2): the SEQUENTIAL-reload half of the same lesson. The
// guard above coalesced CONCURRENT re-entry; a SECOND, deliberate reload on a
// DIRTY project still reached doNew's native dialog (by design then - a
// modal nobody answers under automation, and a human double-answer corrupted
// the project). The question now rides an in-app house modal
// (openSampleReloadConfirm below): cancel leaves the project untouched, ok
// arms sampleReloadConsent so doNew does not ask a second time. The guard,
// the in-flight promise and the finally-clear all stand.
let sampleLoadInFlight = null;
async function loadSampleProject() {
  if (sampleLoadInFlight) return sampleLoadInFlight;
  // S48 (task-86 item 2): a DIRTY project asks IN-APP before anything is
  // touched (the native dialog is gone from this path - the S41/S47 lesson).
  // Cancel resolves false and returns; ok arms the one-shot consent flag so
  // doNew does not ask a second time.
  if (state.dirty && !(await openSampleReloadConfirm())) return;
  // The await above opened a re-entry window (a second caller can join the
  // same pending decision) - the coalescing guard still stands.
  if (sampleLoadInFlight) return sampleLoadInFlight;
  sampleReloadConsent = true;
  sampleLoadInFlight = (async () => {
    try {
      if (!doNew(getPreset('shorts'))) return; // S48: the consent flag rides here - the dialog already asked
      const dims = cardDims();
      const card1Title = t('sample.card1.title');
      const card2Title = t('sample.card2.title');
      const p1 = await window.api.saveCard(
        drawCard({
          title: card1Title, subtitle: t('sample.card1.subtitle'),
          styleId: CARD_STYLES[0].id, layout: 'intro',
          width: dims.width, height: dims.height
        }),
        cardFileName(card1Title)
      );
      const p2 = await window.api.saveCard(
        drawCard({
          title: card2Title, subtitle: t('sample.card2.subtitle'),
          styleId: (CARD_STYLES[1] || CARD_STYLES[0]).id, layout: 'hook',
          width: dims.width, height: dims.height
        }),
        cardFileName(card2Title)
      );
      const [m1, m2] = await importMedia([p1, p2]);
      if (!m1 || !m2) throw new Error('sample cards could not be imported');
      // two 3.2 s cards back-to-back, gentle fades (the title-card modal's pattern)
      insertCard(m1.id, 0, 3.2, { fadeIn: 0.25, fadeOut: 0.25 });
      insertCard(m2.id, 3.2, 3.2, { fadeIn: 0.25, fadeOut: 0.25 });
      // one caption cue spanning both cards (*emphasis* markup demo)
      addSubtitleCue({ start: 0.4, end: 5.8, text: t('sample.caption') });
      setProjectName(t('sample.name'));
      state.playhead = 0;
      renderSubs();
      renderMediaBin();
      updateTitle();
      refreshPreviewEmpty();
      closeWelcome();
      setStatus(t('sample.status'));
      toast(t('sample.toast'), 'good', 5200);
    } catch (e) {
      toast(t('sample.failed', { message: String((e && e.message) || e) }), 'bad', 6000);
    }
  })();
  try {
    return await sampleLoadInFlight;
  } finally {
    sampleLoadInFlight = null;
    sampleReloadConsent = false; // belt-and-braces: the flag is one-shot
  }
}

// ---------- Sprint 48 (task-86 item 2): the sample-reload in-app dialog ----------
// The S41 guard coalesced CONCURRENT sample loads; a SEQUENTIAL reload on a
// DIRTY project still hit doNew's native dialog. The S41/S47 lesson stands:
// native dialogs block under automation - this question rides a runtime-built
// house modal (the S47 #ovd-confirm-modal pattern: role=dialog + aria-modal,
// S19-B focus adoption via the boot() build order, Esc cancels via the root
// keydown + the wireKeys sweep close, cancel takes the opening focus). The
// decision resolves ONCE per open: ok = discard & load, cancel/Esc/✕ = leave
// the project untouched. A second loadSampleProject call while the dialog is
// pending JOINS the same decision (the S41 coalescing stance) - it never
// stacks.
let sampleConfirmDlg = null;     // { root, title, text, okBtn, cancelBtn, closeBtn }
let sampleConfirmPromise = null; // the pending decision (true = load, false = cancel)
let sampleConfirmSettle = null;  // (ok: boolean) => void - the one settle per open

function buildSampleConfirmDialog() {
  const root = document.createElement('div');
  root.id = 'sample-confirm-modal';
  root.className = 'modal hidden';
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');

  const box = document.createElement('div');
  box.className = 'modal-box sample-confirm-box';

  const titleRow = document.createElement('div');
  titleRow.className = 'modal-title';
  const title = document.createElement('span');
  title.id = 'sample-confirm-title';
  const closeBtn = document.createElement('button');
  closeBtn.id = 'sample-confirm-close';
  closeBtn.className = 'mini close';
  closeBtn.type = 'button';
  closeBtn.textContent = '✕';
  titleRow.append(title, closeBtn);

  // body: the discard explanation - every line re-read from the catalog on
  // open (the BULK_ORG_COPY pattern; a locale switch is picked up next time)
  const body = document.createElement('div');
  body.className = 'modal-body sample-confirm-body';
  const text = document.createElement('div');
  text.className = 'sample-confirm-text';
  body.append(text);

  const actions = document.createElement('div');
  actions.className = 'modal-actions';
  const cancelBtn = document.createElement('button');
  cancelBtn.id = 'sample-confirm-cancel';
  cancelBtn.className = 'tbtn';
  cancelBtn.type = 'button';
  cancelBtn.setAttribute('data-autofocus', ''); // safe default: cancel takes focus
  const okBtn = document.createElement('button');
  okBtn.id = 'sample-confirm-ok';
  okBtn.className = 'tbtn accent big';
  okBtn.type = 'button';
  actions.append(cancelBtn, okBtn);

  box.append(titleRow, body, actions);
  root.appendChild(box);
  document.body.appendChild(root);

  sampleConfirmDlg = { root, title, text, okBtn, cancelBtn, closeBtn };

  closeBtn.addEventListener('click', () => { if (sampleConfirmSettle) sampleConfirmSettle(false); });
  cancelBtn.addEventListener('click', () => { if (sampleConfirmSettle) sampleConfirmSettle(false); });
  okBtn.addEventListener('click', () => { if (sampleConfirmSettle) sampleConfirmSettle(true); });
  // Esc cancels THIS dialog (the welcome overlay / covers modal behind stays
  // open): stopPropagation keeps the key out of the wireKeys close-everything
  // sweep (the S47 ovd-confirm precedent). Enter on the focused ok button
  // confirms via the native button activation.
  root.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (sampleConfirmSettle) sampleConfirmSettle(false); }
  });
}

function wireSampleConfirm() {
  buildSampleConfirmDialog(); // BEFORE wireModalFocus() in boot() - S19-B adoption
}

// Returns Promise<boolean>: true = the user chose "discard & load sample",
// false = cancel (the project stays untouched). Idempotent while pending -
// concurrent callers join the SAME decision (the S41 coalescing stance), so
// the dialog never stacks and the load runs exactly once.
function openSampleReloadConfirm() {
  if (sampleConfirmPromise) return sampleConfirmPromise;
  if (!sampleConfirmDlg) return Promise.resolve(false); // dialog unavailable: refuse safely
  const d = sampleConfirmDlg;
  // re-read the catalog on every open: a locale switch is picked up next time
  const title = t('sample.confirm.title');
  d.title.textContent = title;
  d.root.setAttribute('aria-label', title);
  d.closeBtn.setAttribute('aria-label', t('sample.confirm.close.aria'));
  d.closeBtn.title = t('sample.confirm.close.aria');
  d.text.textContent = t('sample.confirm.text');
  d.cancelBtn.textContent = t('sample.confirm.cancel');
  d.okBtn.textContent = t('sample.confirm.ok');
  d.root.classList.remove('hidden');
  sampleConfirmPromise = new Promise((resolve) => {
    sampleConfirmSettle = (ok) => {
      sampleConfirmSettle = null;
      sampleConfirmPromise = null;
      d.root.classList.add('hidden');
      resolve(ok);
    };
  });
  return sampleConfirmPromise;
}

// The wireKeys sweep close (belt-and-braces; the root keydown normally
// intercepts Esc first): a sweep close counts as CANCEL (the safe default).
function closeSampleConfirm() {
  if (sampleConfirmSettle) sampleConfirmSettle(false);
}

function updateTitle() {
  const nameEl = $('project-name');
  if (nameEl && nameEl.value !== state.project.name) nameEl.value = state.project.name;
  const dot = $('dirty-dot');
  if (dot) dot.classList.toggle('hidden', !state.dirty);
  document.title = (state.dirty ? '• ' : '') + state.project.name + ' - NovaCut Studio';
  updateFormatChip();
}

// ---------- autosave + recovery ----------
const AUTOSAVE_MS = 20000;
let autosaveTimer = null;
// Sprint 35 (task-71 item 2): autosave TRUST audit. Before: the failure path
// was a bare catch ("autosave must never break editing") - a project could
// fail autosave for minutes (full disk, locked userData) with zero feedback,
// and the allClips() guard silently skipped subtitle/marker-only projects.
// Now: consecutive failures are counted and surface ONE warning toast per
// streak (state keeps working - the catch still never breaks editing), the
// counter resets on the first success, and every success refreshes a visible
// "Autosaved HH:MM:SS" indicator in the status bar (#status-autosave).
let autosaveFailStreak = 0;
let autosaveWarnedThisStreak = false;

function updateAutosaveIndicator() {
  const el = $('status-autosave');
  if (!el) return;
  if (!state.lastAutosave) { el.textContent = ''; el.classList.add('hidden'); return; }
  try {
    el.textContent = t('status.autosave.at', { time: new Date(state.lastAutosave).toLocaleTimeString() });
    el.classList.remove('hidden');
  } catch (e) { /* i18n must never break the indicator */ }
}

// Once the project is saved (or reset), the autosave snapshot is stale: clear
// the pointer so offerRecovery() can never offer it on a later launch and
// overwrite the newer file with an old one.
async function clearAutosavePointer() {
  try { await window.api.sessionSet({ autosave: null }); } catch (e) { /* best effort */ }
}

async function autosaveTick() {
  if (!state.dirty) return;
  // S35 (task-71 item 2): the old `!allClips().length` guard dropped
  // subtitle-only / marker-only projects from autosave entirely - state.dirty
  // is already the correct "there is unsaved work" gate (newProject seeds
  // dirty=false, so an untouched project never autosaves).
  try {
    const ud = await window.api.userData();
    const p = ud + '\\autosave\\last.ncproj';
    await window.api.writeProject(p, serializeProject());
    state.lastAutosave = Date.now();
    await window.api.sessionSet({
      autosave: { path: p, at: Date.now(), name: state.project.name, project: state.currentFile || '' }
    });
    autosaveFailStreak = 0;
    autosaveWarnedThisStreak = false;
    updateAutosaveIndicator();
  } catch (e) {
    autosaveFailStreak++;
    if (autosaveFailStreak >= 3 && !autosaveWarnedThisStreak) {
      autosaveWarnedThisStreak = true; // ONE warning per streak, not per tick
      toast(t('status.autosave.fail'), 'bad', 9000);
    }
  }
}

async function offerRecovery() {
  const session = await readSession();
  const auto = session.autosave;
  if (!auto || !auto.at) return;
  if (auto.project && auto.project === state.currentFile) return;
  const card = document.querySelector('.welcome-card');
  if (!card) return;
  const bar = document.createElement('div');
  bar.className = 'recovery-bar';
  const text = document.createElement('div');
  text.className = 'recovery-text';
  const when = new Date(auto.at);
  text.innerHTML = t('proj.recovery.head');
  const span = document.createElement('span');
  span.textContent = ` ${auto.name || t('proj.recovery.autosave')} · ${when.toLocaleString()}`;
  text.appendChild(span);
  const recover = document.createElement('button');
  recover.className = 'tbtn accent';
  recover.textContent = t('proj.recovery.recover');
  const dismiss = document.createElement('button');
  dismiss.className = 'mini pill';
  dismiss.textContent = t('proj.recovery.dismiss');
  recover.addEventListener('click', async () => {
    try {
      const json = await window.api.readProject(auto.path);
      deserialize(json);
      state.currentFile = auto.project || null;
      renderMediaBin();
      renderBrandPicker();
      renderStudio();
      updateTitle();
      refreshPreviewEmpty();
      closeWelcome();
      toast(t('proj.recovery.done'), 'good');
      void maybeAutoProxy('open'); // S35 (task-71 item 7): same auto-proxy pass as a file open
    } catch (e) {
      toast(t('proj.recovery.fail'), 'bad');
    }
  });
  dismiss.addEventListener('click', async () => {
    bar.remove();
    await window.api.sessionSet({ autosave: null });
  });
  bar.append(text, recover, dismiss);
  card.insertBefore(bar, card.querySelector('.welcome-body'));
}

// ---------- welcome screen ----------
function buildWelcomePresetCards() {
  const host = $('preset-cards');
  if (!host) return;
  host.innerHTML = '';
  for (const p of PROJECT_PRESETS) {
    const b = document.createElement('button');
    b.className = 'preset-card' + (state.project.preset === p.id ? ' active' : '');
    const emoji = document.createElement('span');
    emoji.className = 'preset-emoji';
    emoji.textContent = p.emoji;
    const copy = document.createElement('span');
    const name = document.createElement('b');
    name.textContent = dataLabel('preset', p.id, 'label', p.label);
    const aspect = document.createElement('span');
    aspect.className = 'preset-aspect';
    aspect.textContent = `${p.aspect} · ${p.width}×${p.height}`;
    const blurb = document.createElement('span');
    blurb.className = 'preset-blurb';
    blurb.textContent = dataLabel('preset', p.id, 'blurb', p.blurb);
    copy.append(name, aspect, blurb);
    b.append(emoji, copy);
    b.addEventListener('click', async () => {
      setProjectPreset(p);
      buildWelcomePresetCards();
      closeWelcome();
      toast(t('welcome.format.set', { label: dataLabel('preset', p.id, 'label', p.label) }), 'good');
      await doImport();
    });
    host.appendChild(b);
  }
}

async function renderRecent() {
  const host = $('recent-list');
  if (!host) return;
  host.innerHTML = '';
  // Sprint 49 (task-87): the welcome list rides the S49 ui-prefs recent list
  // (readRecentProjects) - the same source as the toolbar switcher. The
  // legacy session.recent slot is no longer read here (it still exists for
  // the rememberProject bookkeeping; decision documented at the S49 block).
  const recent = await readRecentProjects();
  if (!recent.length) {
    const empty = document.createElement('div');
    empty.className = 'recent-empty';
    empty.textContent = t('welcome.recent.empty');
    host.appendChild(empty);
    return;
  }
  for (const item of recent) {
    const b = document.createElement('button');
    b.className = 'recent-item';
    const emoji = document.createElement('span');
    emoji.className = 'recent-emoji';
    emoji.textContent = '💾';
    const copy = document.createElement('span');
    const name = document.createElement('b');
    name.textContent = item.name || item.path;
    const meta = document.createElement('span');
    meta.textContent = item.at ? new Date(item.at).toLocaleDateString() : '';
    copy.append(name, meta);
    b.append(emoji, copy);
    b.title = item.path;
    b.addEventListener('click', () => {
      // Sprint 49 (task-87): the switch rides openRecentProject - the dirty
      // question is answered IN-APP by the house guard dialog (NO native
      // confirm on this path - the S41/S47/S48 lesson).
      void openRecentProject(item.path);
    });
    host.appendChild(b);
  }
}

async function openWelcome() {
  state.welcomeOpen = true;
  buildWelcomePresetCards();
  await renderRecent();
  $('welcome').classList.remove('hidden');
  if (!$('welcome').dataset.recoveryChecked) {
    $('welcome').dataset.recoveryChecked = '1';
    await offerRecovery();
  }
}
function closeWelcome() {
  state.welcomeOpen = false;
  $('welcome').classList.add('hidden');
  maybeStartTour(); // first launch only - the prefs flag makes this a no-op after
}

function wireWelcome() {
  $('welcome-close').addEventListener('click', closeWelcome);
  $('welcome-start').addEventListener('click', async () => { closeWelcome(); await doImport(); });
  $('welcome-open').addEventListener('click', async () => { const ok = await doOpen(); if (ok) closeWelcome(); });
  // Sprint 20A: first-run 2.0 - the generated-content sample project
  $('welcome-sample').addEventListener('click', loadSampleProject);
  $('btn-logo').addEventListener('click', openWelcome);
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && state.welcomeOpen) closeWelcome();
  });
}

// ---------- opt-in local crash reporting UI (Sprint 20A / task-46) ----------
// The toggle lives in the help modal (index.html #crash-toggle) and persists
// through the house ui-prefs pattern (writeUiPrefs -> userData/ui-prefs.json,
// crashReports key); main.js reads that same file DIRECTLY at crash time
// (documented in main.js), so no prefs IPC exists. Default OFF = opt-in.
// "View crash logs" (#crash-view) opens userData/crash-logs via the
// crash:openLogs IPC (shell.openPath in main) - folder-opening chosen over
// an in-app list (documented in main.js).
async function wireCrashToggle() {
  const box = $('crash-toggle');
  const view = $('crash-view');
  if (!box) return;
  try {
    const prefs = await readUiPrefs();
    box.checked = prefs.crashReports === true; // anything else = OFF (opt-in)
  } catch (e) { box.checked = false; }
  box.addEventListener('change', async () => {
    await writeUiPrefs({ crashReports: box.checked });
    toast(box.checked ? t('crash.toast.on') : t('crash.toast.off'), 'info');
  });
  if (view) {
    view.addEventListener('click', async () => {
      try {
        const r = await window.api.crashOpenLogs();
        if (r && r.error) throw new Error(r.error);
      } catch (e) {
        toast(t('crash.toast.openfail', { message: String((e && e.message) || e) }), 'bad', 5000);
      }
    });
  }
}

// ---------- onboarding tour (S8, refreshed Sprint 20A / task-46) ----------
// First-run guided tour. The S8 5-step flow predates S13-S19; the refresh
// keeps the skeleton (import -> timeline -> creator tools -> export -> fun)
// and inserts a step per new surface: multicam, covers, review, the media
// management trio (albums/disk/versions) and the language switcher.
// Step copy is locale-driven (titleKey/textKey -> t(); the S19-A catalog):
// <b> markup inside the values is static/trusted (data-i18n-html contract).
// Persistence is unchanged: session:set only whitelists the recent/autosave
// keys (main.js drops anything else), and localStorage is keyed by the
// per-launch 127.0.0.1:<ephemeral-port> origin, so the tourDone flag lives
// in a tiny prefs JSON in userData (readUiPrefs/writeUiPrefs below). Skip +
// never-show-again behaviour is untouched.
const TOUR_STEPS = [
  {
    target: '#btn-import',
    titleKey: 'tour.import.title',
    textKey: 'tour.import.text'
  },
  {
    target: '#timeline-panel',
    titleKey: 'tour.timeline.title',
    textKey: 'tour.timeline.text'
  },
  {
    target: '.right-tools',
    titleKey: 'tour.tools.title',
    textKey: 'tour.tools.text'
  },
  {
    target: '#btn-multicam',
    titleKey: 'tour.multicam.title',
    textKey: 'tour.multicam.text'
  },
  {
    target: '#btn-covers',
    titleKey: 'tour.covers.title',
    textKey: 'tour.covers.text'
  },
  {
    target: '#btn-review',
    titleKey: 'tour.review.title',
    textKey: 'tour.review.text'
  },
  {
    target: '#btn-albums',
    titleKey: 'tour.manage.title',
    textKey: 'tour.manage.text'
  },
  {
    target: '#btn-locale',
    titleKey: 'tour.locale.title',
    textKey: 'tour.locale.text'
  },
  {
    target: '#btn-export',
    titleKey: 'tour.export.title',
    textKey: 'tour.export.text'
  },
  {
    target: null,
    titleKey: 'tour.fun.title',
    textKey: 'tour.fun.text'
  }
];
let tourOpen = false;
let tourStep = 0;
let tourFlagChecked = false;

let uiPrefsPath = null;
async function getUiPrefsPath() {
  if (!uiPrefsPath) {
    const ud = await window.api.userData();
    uiPrefsPath = ud + '\\ui-prefs.json';
  }
  return uiPrefsPath;
}

async function readUiPrefs() {
  try {
    return JSON.parse(await window.api.readProject(await getUiPrefsPath())) || {};
  } catch (e) {
    return {}; // first run / unreadable file: treat as empty prefs
  }
}

async function writeUiPrefs(patch) {
  try {
    const cur = await readUiPrefs();
    await window.api.writeProject(await getUiPrefsPath(), JSON.stringify({ ...cur, ...patch }));
  } catch (e) { /* the tour must never break the app */ }
}

// ---------- i18n (Sprint 19A) ----------
// Locale persistence rides the house ui-prefs file (userData/ui-prefs.json -
// the same file the S8 tour flag and smart albums live in). setLocaleStore
// injects load/save; initLocale() resolves the boot locale (a persisted,
// supported choice wins, else navigator.language 'zh*' -> zh-CN, else en).
setLocaleStore({
  load: async () => {
    try {
      const prefs = await readUiPrefs();
      return typeof prefs.locale === 'string' ? prefs.locale : null;
    } catch (e) { return null; }
  },
  save: (loc) => { writeUiPrefs({ locale: loc }); }
});

// The index.html static-text approach is ONE data-i18n walker (documented in
// the Sprint 19A report): markup keeps its structure and ids, each translatable
// surface carries an attribute contract -
//   data-i18n       -> textContent        data-i18n-html -> innerHTML (catalog
//     values are static/trusted strings, never user input)
//   data-i18n-title -> title              data-i18n-aria -> aria-label
//   data-i18n-ph    -> placeholder
// Nodes whose text is JS-owned (status bar, selection counts, dynamic panels,
// BULK_ORG_COPY titles) carry NO attribute; their render code calls t().
function applyLocaleDom() {
  for (const el of document.querySelectorAll('[data-i18n]')) {
    el.textContent = t(el.getAttribute('data-i18n'));
  }
  for (const el of document.querySelectorAll('[data-i18n-html]')) {
    el.innerHTML = t(el.getAttribute('data-i18n-html'));
  }
  for (const el of document.querySelectorAll('[data-i18n-title]')) {
    el.setAttribute('title', t(el.getAttribute('data-i18n-title')));
  }
  for (const el of document.querySelectorAll('[data-i18n-aria]')) {
    el.setAttribute('aria-label', t(el.getAttribute('data-i18n-aria')));
  }
  for (const el of document.querySelectorAll('[data-i18n-ph]')) {
    el.setAttribute('placeholder', t(el.getAttribute('data-i18n-ph')));
  }
  // screen readers + spellcheck follow the UI language (a11y).
  document.documentElement.lang = getLocale() === 'zh-CN' ? 'zh-CN' : 'en';
  updateLocaleButton();
}

// The switcher button shows the locale you would SWITCH TO (house toolbar
// convention: compact icon-style button with title + aria-label).
function updateLocaleButton() {
  const btn = $('btn-locale');
  if (!btn) return;
  const cur = getLocale();
  const other = SUPPORTED_LOCALES.find(l => l !== cur) || SUPPORTED_LOCALES[0];
  btn.textContent = LOCALE_LABELS[other] || other;
}

function wireLocale() {
  const btn = $('btn-locale');
  if (btn) {
    btn.addEventListener('click', () => {
      const cur = getLocale();
      const other = SUPPORTED_LOCALES.find(l => l !== cur) || SUPPORTED_LOCALES[0];
      setLocale(other); // persists via ui-prefs + notifies; the subscriber re-renders
    });
  }
  onLocaleChange(() => {
    applyLocaleDom();
    // Re-render the JS-built/open surfaces that carry extracted strings.
    const help = $('help-modal');
    if (help && !help.classList.contains('hidden')) openHelp();
    // Sprint 20A: the tour card is t()-driven too - re-render the current
    // step when the locale switches mid-tour.
    if (tourOpen) renderTourStep();
    // Sprint 23B: the context chips are t()-driven JS-built DOM - re-render
    // them when the locale switches with the Covers modal open.
    // Sprint 41 (task-80 item 3): the plan registry section is t()-driven
    // JS-built DOM too (the typed name survives via cvPlanNameDraft).
    const cvModal = $('covers-modal');
    if (cvModal && !cvModal.classList.contains('hidden')) {
      renderCvContextChips();
      renderCvPlanSection();
    }
    // Sprint 24B: the Shorts repurposing chips (fit + caption style) and the
    // per-row preview chips are t()-driven JS-built DOM too.
    const shModal = $('shorts-modal');
    if (shModal && !shModal.classList.contains('hidden')) {
      renderShortsPipelineControls();
      if (shLastPlan) renderShortsList(shLastPlan);
    }
    updateMediaBulkBar();
    // Sprint 26C: the batch relink dialog is t()-driven JS-built DOM - re-render
    // its chrome + rows when the locale switches with the dialog open (picks
    // survive via the mediaId-keyed state map; mid-apply is left alone).
    if (relinkBatchDlg && !relinkBatchDlg.root.classList.contains('hidden') && !relinkBatchDlg.applying) {
      renderRelinkBatchChrome();
      renderRelinkBatchList(relinkBatchDlg.lastMissing);
    }
    const versions = $('versions-modal');
    if (versions && !versions.classList.contains('hidden') && $('vs-cap-note')) {
      $('vs-cap-note').textContent = t('versions.capnote', { n: RETENTION_CAP });
    }
    // Sprint 30B: the profile chips + line-break preview are t()-driven
    // JS-built DOM in the Captions tab - re-render them on locale switch.
    if (subsTab === 'subs') { renderSubtitleProfiles(); renderSubProfilePreview(); }
    // Sprint 53B (task-96): the queue dock rows (priority selects, dep
    // chips, waiting hints, cycle banner) are t()-driven JS-built DOM too.
    if (!$('export-queue').classList.contains('hidden')) renderQueueDock();
    // Sprint 55B (task-98): the batch dialog's JS-built surfaces (source
    // chips, mapping rows, preview, name-field options) are t()-driven too -
    // re-render them when the locale switches with the dialog open (the CSV
    // text + mapping picks survive in bsMapping).
    const btModal = $('batch-modal');
    if (btModal && !btModal.classList.contains('hidden')) {
      renderBatchSourceChips();
      renderBatchSourceNote();
      renderBatchMapping();
      renderBatchNameFieldOptions(parseCsv(bsCsvText()).headers);
      bsRecompute();
    }
    // Sprint 58B (task-101): the chain card's rows + state text are t()-driven
    // too; the open builder's step rows + preview re-render as well (the
    // S55-B dialog precedent - the editor state survives in cbSteps).
    renderChainList();
    const cbModal = $('chain-modal');
    if (cbModal && !cbModal.classList.contains('hidden')) {
      renderChainSteps();
      cbRecompute();
    }
    // Sprint 56B (task-99): the template card's rows + state text are
    // t()-driven JS-built DOM too - re-render them on locale switch.
    renderTemplateList();
    // Sprint 54B (task-97): the macro card's list rows + state text are
    // t()-driven JS-built DOM too - re-render them on locale switch.
    renderMacroList();
  });
  applyLocaleDom();
}

async function maybeStartTour() {
  if (tourFlagChecked || tourOpen) return;
  tourFlagChecked = true;
  try {
    const prefs = await readUiPrefs();
    if (prefs.tourDone === true) return;
    startTour();
  } catch (e) { /* never block editing on the tour flag */ }
}

function startTour() {
  const t = $('tour');
  if (!t) return;
  tourOpen = true;
  tourStep = 0;
  t.classList.remove('hidden');
  renderTourStep();
}

function endTour(markDone) {
  tourOpen = false;
  const t = $('tour');
  if (t) {
    t.classList.add('hidden');
    t.classList.remove('dim');
  }
  if (markDone) writeUiPrefs({ tourDone: true });
}

function renderTourStep() {
  const step = TOUR_STEPS[tourStep];
  if (!step) { endTour(true); return; }
  // Sprint 20A: step copy + chrome route through t() (the S19-A catalogs);
  // the counter keeps its interpolated shape for both locales.
  $('tour-step').textContent = t('tour.counter', { n: tourStep + 1, total: TOUR_STEPS.length });
  $('tour-title').textContent = t(step.titleKey);
  $('tour-text').innerHTML = t(step.textKey); // static catalog strings (trusted)
  const dots = $('tour-dots');
  dots.innerHTML = '';
  TOUR_STEPS.forEach((_, i) => {
    const d = document.createElement('i');
    if (i === tourStep) d.className = 'on';
    dots.appendChild(d);
  });
  $('tour-back').disabled = tourStep === 0;
  $('tour-next').textContent = tourStep === TOUR_STEPS.length - 1 ? t('tour.next.final') : t('tour.next');
  positionTour(step);
}

function positionTour(step) {
  const spot = $('tour-spot');
  const card = $('tour-card');
  const root = $('tour');
  if (!spot || !card || !root) return;
  const target = step.target ? document.querySelector(step.target) : null;
  if (!target) {
    // centered card, gentle dim, no spotlight
    spot.classList.add('hidden');
    root.classList.add('dim');
    card.classList.add('tour-centered');
    return;
  }
  root.classList.remove('dim');
  card.classList.remove('tour-centered');
  const r = target.getBoundingClientRect();
  const pad = 8;
  spot.classList.remove('hidden');
  spot.style.left = Math.max(0, r.left - pad) + 'px';
  spot.style.top = Math.max(0, r.top - pad) + 'px';
  spot.style.width = (r.width + pad * 2) + 'px';
  spot.style.height = (r.height + pad * 2) + 'px';
  // card placement: below the target when it fits, otherwise above; clamped
  const cw = 360;
  const ch = card.offsetHeight || 200;
  const x = clamp(r.left + r.width / 2 - cw / 2, 12, Math.max(12, window.innerWidth - cw - 12));
  let y = r.bottom + pad + 14;
  if (y + ch > window.innerHeight - 12) y = Math.max(12, r.top - pad - 14 - ch);
  card.style.left = x + 'px';
  card.style.top = y + 'px';
}

function wireTour() {
  $('tour-skip').addEventListener('click', () => endTour(true));
  $('tour-back').addEventListener('click', () => {
    if (tourStep > 0) { tourStep--; renderTourStep(); }
  });
  $('tour-next').addEventListener('click', () => {
    if (tourStep >= TOUR_STEPS.length - 1) {
      endTour(true);
      toast(t('tour.done'), 'good', 3600);
    } else {
      tourStep++;
      renderTourStep();
    }
  });
  window.addEventListener('resize', () => {
    if (tourOpen) positionTour(TOUR_STEPS[tourStep]);
  });
}

// ---------- preview empty state ----------
function refreshPreviewEmpty() {
  const has = allClips().length > 0;
  const el = $('preview-empty');
  if (el) el.classList.toggle('hidden', has);
  const tl = $('timeline-empty');
  if (tl) tl.classList.toggle('hidden', has);
}

// ---------- transport ----------
function wireTransport() {
  $('tp-play').addEventListener('click', () => preview.togglePlay());
  $('tp-start').addEventListener('click', () => preview.stop());
  $('tp-back').addEventListener('click', () => preview.stepFrame(-1));
  $('tp-fwd').addEventListener('click', () => preview.stepFrame(1));
  $('tp-end').addEventListener('click', () => preview.seek(timelineDuration()));
  $('tp-loop').addEventListener('click', () => {
    state.loop = !state.loop;
    $('tp-loop').classList.toggle('active', state.loop);
    $('tp-loop').style.background = state.loop ? 'linear-gradient(135deg,#FF5C93,#FF8FC7)' : '';
    $('tp-loop').style.color = state.loop ? '#fff' : '';
  });
  $('master-volume').addEventListener('input', e => { state.masterVolume = parseFloat(e.target.value); });
  $('btn-record').addEventListener('click', toggleRecord);
  $('zoom-select').addEventListener('change', e => { state.zoom = parseFloat(e.target.value); $('tl-zoom').value = state.zoom; redrawTimeline(); });
}

// ---------- timeline toolbar ----------
function wireTimelineTools() {
  $('tl-zoom').addEventListener('input', e => { state.zoom = parseFloat(e.target.value); redrawTimeline(); });
  $('tl-zoom-in').addEventListener('click', () => { state.zoom = Math.min(8, state.zoom * 1.3); $('tl-zoom').value = state.zoom; redrawTimeline(); });
  $('tl-zoom-out').addEventListener('click', () => { state.zoom = Math.max(0.2, state.zoom / 1.3); $('tl-zoom').value = state.zoom; redrawTimeline(); });
  $('btn-marker').addEventListener('click', addMarkerAtPlayhead);
  $('btn-close-gap').addEventListener('click', () => {
    const sel = selectedClip();
    const track = sel ? findClipTrack(sel.id) : state.project.tracks[0];
    if (closeGap(track ? track.id : null)) toast(t('toast.gap.closed'), 'good');
    else toast(t('toast.gap.nogap'), 'warn');
  });
  $('chk-beats').addEventListener('change', e => { toggleBeatGrid(e.target.checked); renderBeatsInfo(); });
}

function addMarkerAtPlayhead() {
  addMarker(state.playhead, 'marker');
  setStatus(t('status.marker', { tc: fmtTC(state.playhead, state.project.fps) }));
  toast(t('toast.marker.added'), 'info', 1600);
}

// Ctrl+Shift+K (Sprint 9B): key ALL FOUR motion properties of the selected
// video clip at the playhead in ONE history step. Props that already carry a
// key at this t are left untouched (the engine's addKeyframe would only
// replace them with the identical evaluated value). The Motion inspector
// section (props.js) stays the per-property editing surface.
function addKeyframesAtPlayhead() {
  const clip = selectedClip();
  if (!clip) { toast(t('toast.keyframe.needclip'), 'warn', 2200); return; }
  const media = getMedia(clip.mediaId);
  if (!media || media.kind !== 'video') { toast(t('toast.keyframe.videoonly'), 'warn', 2200); return; }
  const t0 = Math.min(Math.max(0, state.playhead - clip.start), Math.max(0, clip.duration));
  const rt = resolveTransform(clip, t0); // effective value per prop (keys or statics)
  let list = Array.isArray(clip.keyframes) ? clip.keyframes : [];
  let added = 0;
  for (const prop of KEYFRAME_PROPS) {
    if (keyAt(list, t0, prop)) continue; // already keyed right here
    list = addKeyframe(list, { t: t0, prop, value: rt[prop], ease: 'linear' });
    added++;
  }
  if (!added) { toast(t('toast.keyframe.allkeyed'), 'info', 2200); return; }
  macro.setClipProp(clip.id, 'keyframes', list); // one history step (S54-B: rides the macro wrapper)
  const tc = fmtTC(state.playhead, state.project.fps);
  // English needs singular/plural variants; Chinese does not - the catalog
  // carries both forms per locale and t() interpolates what each uses.
  toast(t(added === 1 ? 'toast.keyframe.added.one' : 'toast.keyframe.added.many', { tc, n: added }), 'good', 2400);
  setStatus(t('status.keyframe', { tc }));
}

// ---------- toolbar ----------
function setTool(tool) {
  state.tool = tool;
  $('tool-select').classList.toggle('active', tool === 'select');
  $('tool-razor').classList.toggle('active', tool === 'razor');
}

function wireToolbar() {
  $('btn-import').addEventListener('click', doImport);
  $('btn-import2').addEventListener('click', doImport);
  $('btn-save').addEventListener('click', doSave);
  $('btn-open').addEventListener('click', doOpen);
  $('btn-new').addEventListener('click', () => doNew());
  $('btn-export').addEventListener('click', () => openExportModal(false));
  $('btn-montage').addEventListener('click', openMontage);
  $('btn-montage2').addEventListener('click', openMontage);
  $('btn-templates').addEventListener('click', openTemplates);
  $('btn-autocut').addEventListener('click', openAutoCut);
  $('btn-scenecuts').addEventListener('click', openSceneCuts);
  $('btn-titlecard').addEventListener('click', openCardModal);
  $('btn-card2').addEventListener('click', openCardModal);
  $('btn-help').addEventListener('click', openHelp);
  $('btn-safe').addEventListener('click', () => {
    state.safeZones = !state.safeZones;
    $('btn-safe').classList.toggle('active', state.safeZones);
    toast(state.safeZones ? t('toast.safe.on') : t('toast.safe.off'), 'info', 1800);
  });
  $('btn-format').addEventListener('click', openFormatModal);

  $('tool-select').addEventListener('click', () => setTool('select'));
  $('tool-razor').addEventListener('click', () => setTool('razor'));
  $('btn-split').addEventListener('click', () => { if (splitAtPlayhead().length) setStatus(t('status.split')); else setStatus(t('status.split.none')); });
  // S54-B: delete rides deleteSelectionRouted (single-selection deletes are
  // captured while a macro session is active; everything else unchanged).
  $('btn-delete').addEventListener('click', () => { if (deleteSelectionRouted()) setStatus(t('status.deleted')); refreshPreviewEmpty(); });
  $('btn-undo').addEventListener('click', () => { if (!undo()) setStatus(t('status.undo.none')); refreshPreviewEmpty(); });
  $('btn-redo').addEventListener('click', () => { if (!redo()) setStatus(t('status.redo.none')); refreshPreviewEmpty(); });
  $('chk-snap').addEventListener('change', e => { state.snap = e.target.checked; });

  $('project-name').addEventListener('change', (e) => {
    if (setProjectName(e.target.value)) updateTitle();
    else e.target.value = state.project.name;
  });

  // close ctx menu on outside click
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#ctxmenu')) $('ctxmenu').classList.add('hidden');
  });

  // OS file drop
  document.addEventListener('dragover', e => e.preventDefault());
  document.addEventListener('drop', async (e) => {
    e.preventDefault();
    const files = [...(e.dataTransfer.files || [])];
    if (!files.length) return;
    const paths = files.map(f => window.api.getPathForFile(f)).filter(Boolean);
    if (!paths.length) return;
    const subs = paths.filter(isSubtitleFile);
    const mediaPaths = paths.filter(p => !isSubtitleFile(p));
    if (mediaPaths.length) {
      setStatus(t('status.importing', { n: paths.length }));
      await importMedia(mediaPaths);
      renderMediaBin();
      toast(t('toast.imported', { n: mediaPaths.length }), 'good');
    }
    for (const sp of subs) {
      try {
        const text = await window.api.readProject(sp);
        importSubtitleCues(parseSubtitles(text, sp.slice(sp.lastIndexOf('.'))));
        switchTab('subs');
        renderSubs();
      } catch (err) { /* ignore a broken subtitle file */ }
    }
  });
}

// ---------- export ----------
const FMT_EXT = { mp4: 'mp4', mov: 'mov', webm: 'webm', mp3: 'mp3', wav: 'wav' };
const AUDIO_ONLY_FORMATS = new Set(['mp3', 'wav']);
let exportTargetState = new Map(); // targetId -> checked

// ---------- encoder selection UI (Sprint 15B, task-32) ----------
// The catalog comes from the media:encoders IPC (main.js probe mirror, cached
// per app session). Preset ladders are mirrored from renderer/js/encoders.js
// (NVENC_PRESETS / QSV_PRESETS / AMF_QUALITIES - that module keeps the enum
// truth but does not export its tables; cli/cli.mjs validates the same tables
// and exporter.js applies them as argv overrides).
// >>> encoder preset ladders (kept in sync: renderer/js/encoders.js) >>>
const ENCODER_PRESET_LADDERS = {
  h264_nvenc: ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7'],
  h264_qsv: ['veryfast', 'faster', 'fast', 'medium', 'slow', 'slower', 'veryslow'],
  h264_amf: ['speed', 'balanced', 'quality'],
  libx264: ['ultrafast', 'superfast', 'veryfast', 'faster', 'fast', 'medium', 'slow', 'slower', 'veryslow', 'placebo'],
  // Sprint 15D follow-up B (task-41): mirrors cli/cli.mjs ENCODER_PRESETS +
  // encoders.js SVT_PRESETS/NVENC_PRESETS/QSV_PRESETS. libx265 reuses the
  // x264 speed names starting at veryfast (encoders.js pins 'medium' like
  // libx264); libsvtav1 runs fastest-first ('13'..'0' - SVT-AV1 direction:
  // higher preset = faster); the HEVC/AV1 hardware variants reuse their
  // vendor's ladder (same wrapper options, encoders.js header).
  libx265: ['veryfast', 'faster', 'fast', 'medium', 'slow', 'slower', 'veryslow', 'placebo'],
  libsvtav1: ['13', '12', '11', '10', '9', '8', '7', '6', '5', '4', '3', '2', '1', '0'],
  hevc_nvenc: ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7'],
  av1_nvenc: ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7'],
  hevc_qsv: ['veryfast', 'faster', 'fast', 'medium', 'slow', 'slower', 'veryslow'],
  av1_qsv: ['veryfast', 'faster', 'fast', 'medium', 'slow', 'slower', 'veryslow'],
  // Sprint 26-A follow-up (task-57): the ladder additions S26-A made to
  // exporter.js/cli.mjs but this mirror missed - AMF HEVC/AV1 reuse the
  // speed/balanced/quality enum (their -quality option accepts the same
  // names), libaom-av1 is the -cpu-used ladder written fastest-first
  // ('8'..'0' - libaom direction: higher -cpu-used = faster), same pattern
  // as libsvtav1.
  hevc_amf: ['speed', 'balanced', 'quality'],
  av1_amf: ['speed', 'balanced', 'quality'],
  'libaom-av1': ['8', '7', '6', '5', '4', '3', '2', '1', '0']
};
// <<< encoder preset ladders <<<
// Medium-bucket default per family (encoders.js NVENC_PRESET/QSV_PRESET/
// AMF_QUALITY medium values; libx264 'medium' matches its pinned preset).
// Sprint 15D: libx265 pins 'medium' like libx264; libsvtav1 '8' is the
// SVT-AV1 app/library default (the encoders.js medium bucket); the HEVC/AV1
// hardware variants reuse their vendor's medium-bucket value.
const ENCODER_PRESET_DEFAULTS = {
  h264_nvenc: 'p5', h264_qsv: 'medium', h264_amf: 'balanced', libx264: 'medium',
  libx265: 'medium', libsvtav1: '8', hevc_nvenc: 'p5', av1_nvenc: 'p5',
  hevc_qsv: 'medium', av1_qsv: 'medium',
  // Sprint 26-A follow-up (task-57): medium-bucket defaults like every family
  // (encoders.js AMF_QUALITY medium 'balanced'; AOM_CPU_USED medium '3').
  // libaom's FFmpeg library default is cpu-used '1' (the high bucket) - the
  // dialog follows the medium bucket exactly like libsvtav1's '8'.
  hevc_amf: 'balanced', av1_amf: 'balanced', 'libaom-av1': '3'
};
// Display names + parity-note speeds. The speeds mirror cli/cli.mjs
// ENCODER_SPEEDUP_ESTIMATE (S15 ranking notes: NVENC ~2-4x faster than x264,
// AMF/QSV ~2-3x, VAAPI/VideoToolbox ~2x vs the x264 medium reference).
// Sprint 15D: the hardware HEVC/AV1 variants run ~2-3x like their H.264
// siblings (same vendor wrappers); the SOFTWARE families are SLOWER than
// x264 medium on CPU (AV1 software encode is notably slow) - the note says
// so honestly instead of quoting a speedup. (cli.mjs has no benchmark
// estimate on file for the new families yet and reports speedupVsSoftware 1.)
// kept in sync: renderer/js/encoders.js HW_LABELS + cli/cli.mjs
const HW_DISPLAY = {
  h264_nvenc: 'NVENC H.264',
  h264_amf: 'AMD AMF H.264',
  h264_qsv: 'Intel Quick Sync H.264',
  h264_vaapi: 'VAAPI H.264',
  h264_videotoolbox: 'VideoToolbox H.264',
  // Sprint 15D follow-up B (task-41): extended families (HW_LABELS names the
  // vendors; the dialog convention is "<vendor> <codec>").
  hevc_nvenc: 'NVENC HEVC',
  av1_nvenc: 'NVENC AV1',
  hevc_qsv: 'Intel Quick Sync HEVC',
  av1_qsv: 'Intel Quick Sync AV1',
  // Sprint 26-A follow-up (task-57): the AMF HEVC/AV1 variants surface via
  // HW_PREFERENCE_ALL but this map had no entry - the dropdown/summary fell
  // back to the raw ffmpeg id. Raw literals like the rest of this map
  // (pre-existing i18n backlog; the dropdown option labels for these
  // families route through ENCODER_LABEL_KEYS below instead).
  hevc_amf: 'AMD AMF HEVC',
  av1_amf: 'AMD AMF AV1'
};
// Sprint 15D software display names (dropdown, summary line, parity note).
// Sprint 26-A follow-up (task-57): libaom-av1 joins - the map entry feeds the
// parity note + summary like its siblings; the dropdown option label routes
// through ENCODER_LABEL_KEYS (i18n-aware).
const SW_DISPLAY = { libx264: 'x264', libx265: 'HEVC (x265)', libsvtav1: 'AV1 (SVT)', 'libaom-av1': 'AV1 (libaom)' };
const encoderDisplayName = (name) => HW_DISPLAY[name] || SW_DISPLAY[name] || name;
// Sprint 26-A follow-up (task-57): i18n-aware FULL dropdown labels for the
// families added after S15-D. The HW_DISPLAY/SW_DISPLAY literals stay raw
// (pre-existing backlog - the S19-A/S26-B extraction did not cover the
// encoder display maps); every NEW user-visible label string gets a catalog
// key instead, so zh-CN can use natural punctuation. The keys hold the whole
// option label; the raw paths below compose the " (GPU)" / " - CPU" suffixes.
const ENCODER_LABEL_KEYS = {
  hevc_amf: 'export.encoder.hw.hevc-amf',
  av1_amf: 'export.encoder.hw.av1-amf',
  'libaom-av1': 'export.encoder.sw.libaom'
};
const HW_SPEED_NOTE = {
  h264_nvenc: '~2-4x', h264_amf: '~2-3x', h264_qsv: '~2-3x', h264_vaapi: '~2x', h264_videotoolbox: '~2x',
  // Sprint 15D: HW HEVC/AV1 ~2-3x like their H.264 siblings.
  hevc_nvenc: '~2-3x', av1_nvenc: '~2-3x', hevc_qsv: '~2-3x', av1_qsv: '~2-3x',
  // Sprint 26-A follow-up (task-57): the AMF HEVC/AV1 variants join the
  // ~2-3x tier (same vendor wrapper family as h264_amf's ~2-3x).
  hevc_amf: '~2-3x', av1_amf: '~2-3x',
  // Software families: honest "slower than x264" notes (never a speedup).
  // Sprint 26-A follow-up: libaom-av1 is software AV1 on CPU - "much slower"
  // tier like libsvtav1 (no benchmark on file yet, cli.mjs reports 1).
  libx265: 'slower', libsvtav1: 'much slower', 'libaom-av1': 'much slower'
};
// The encoder ids the export pipeline can build argv for: mirrors
// encoders.js KNOWN_ENCODERS (that set is not exported). Sprint 15D
// follow-up B: libx265/libsvtav1 + the hardware HEVC/AV1 variants join. HW
// runtime-fallback membership (failed hw encoder retries libx264) is
// exporter.js's job and already uses HW_PREFERENCE_ALL - app.js only lists
// ids here, it never decides fallback. Sprint 26-A follow-up (task-57):
// libaom-av1 (libaom software AV1) joins - the last KNOWN_ENCODERS member
// the dialog was missing (the AMF HEVC/AV1 variants ride HW_PREFERENCE_ALL).
const EXPORTABLE_ENCODERS = new Set(['libx264', ...HW_PREFERENCE_ALL, 'libx265', 'libsvtav1', 'libaom-av1']);

let encoderCatalogPromise = null; // in-flight/loaded probe promise (never null after first open)
let encoderList = null;           // resolved [{ id, name, type, vendors }] | null
let encoderCatalogError = '';     // probe failure message ('' = none/pending)

function loadEncoderCatalog() {
  if (encoderCatalogPromise) return encoderCatalogPromise;
  const supported = !!(window.api && typeof window.api.encoders === 'function');
  const p = supported
    ? Promise.resolve(window.api.encoders())
    : Promise.resolve({ encoders: [], error: 'encoder probe unavailable in this host' });
  encoderCatalogPromise = p
    .then(res => {
      if (res && Array.isArray(res.encoders)) {
        encoderList = res.encoders;
        encoderCatalogError = typeof res.error === 'string' ? res.error : '';
      } else {
        encoderList = [];
        encoderCatalogError = 'bad probe response';
      }
      return encoderList;
    })
    .catch(err => {
      encoderList = [];
      encoderCatalogError = String((err && err.message) || err);
      return encoderList;
    });
  return encoderCatalogPromise;
}

// The concrete encoder id the dialog would export with right now ('' = no
// select present). Auto resolves against the probed catalog with the
// encoders.js bestEncoder() ranking; before the probe lands (or when it
// failed) Auto means the x264 fallback - the exporter's default segment.
function selectedEncoderName() {
  const sel = $('exp-encoder');
  if (!sel) return '';
  if (sel.value !== 'auto') return sel.value;
  const list = Array.isArray(encoderList) ? encoderList : [];
  if (!list.length) return 'libx264';
  return bestEncoder(list).name || 'libx264';
}

function populateEncoderSelect() {
  const sel = $('exp-encoder');
  if (!sel) return;
  const prev = sel.value || 'auto';
  sel.innerHTML = '';
  const add = (value, label) => {
    const o = document.createElement('option');
    o.value = value;
    o.textContent = label;
    sel.appendChild(o);
  };
  // Auto keeps the encoders.js default-ranking semantics: best H.264 hardware
  // available, else the x264 fallback. The extended HEVC/AV1 families are
  // OPT-IN - they never win Auto; the user must pick them explicitly.
  add('auto', t('export.encoder.auto.h264'));
  const list = Array.isArray(encoderList) ? encoderList : [];
  // main.js already orders hardware encoders by the extended HW preference
  // (frozen H.264 block first, then HEVC, then AV1); keep that order and drop
  // anything the export pipeline cannot build argv for.
  for (const e of list) {
    const id = e && e.id;
    if (!id || id === 'libx264' || !EXPORTABLE_ENCODERS.has(id) || e.type !== 'hw') continue;
    // Sprint 26-A follow-up (task-57): the S26-A families carry i18n-aware
    // label keys; the pre-S15-D ids keep the raw display-map composition.
    add(id, ENCODER_LABEL_KEYS[id] ? t(ENCODER_LABEL_KEYS[id]) : `${HW_DISPLAY[id] || id} (GPU)`);
  }
  // Sprint 15D: software families. x264 first as the compatibility anchor,
  // then the other cataloged software encoders in probe order (libx265,
  // libsvtav1 - present only when the build compiled them in; Sprint 26-A
  // follow-up adds libaom-av1 to the same whitelist).
  add('libx264', t('export.encoder.x264'));
  for (const e of list) {
    const id = e && e.id;
    if (!id || id === 'libx264' || !EXPORTABLE_ENCODERS.has(id) || e.type !== 'sw') continue;
    add(id, ENCODER_LABEL_KEYS[id] ? t(ENCODER_LABEL_KEYS[id]) : `${SW_DISPLAY[id] || id} - CPU`);
  }
  if ([...sel.options].some(o => o.value === prev)) sel.value = prev;
}

// Refilter the preset select for the currently selected encoder family;
// hidden entirely when the family has no preset knob (vaapi/videotoolbox) or
// the format cannot take an encoder (webm/audio-only).
function refreshEncoderPresetUI() {
  const row = $('exp-preset-row');
  const sel = $('exp-preset');
  if (!row || !sel) return;
  const fmt = $('exp-format') ? $('exp-format').value : 'mp4';
  if (AUDIO_ONLY_FORMATS.has(fmt) || fmt === 'webm') {
    row.classList.add('hidden');
    return;
  }
  const name = selectedEncoderName();
  const ladder = name ? ENCODER_PRESET_LADDERS[name] : null;
  if (!ladder || !ladder.length) {
    row.classList.add('hidden');
    sel.innerHTML = '';
    return;
  }
  const prev = sel.value;
  sel.innerHTML = '';
  for (const p of ladder) {
    const o = document.createElement('option');
    o.value = p;
    o.textContent = p;
    sel.appendChild(o);
  }
  sel.value = ladder.includes(prev) ? prev : (ENCODER_PRESET_DEFAULTS[name] || ladder[0]);
  row.classList.remove('hidden');
}

// Quality-parity note: shown when a non-x264 encoder is selected (short text
// per the S15 ranking notes; Sprint 15D: hardware gets the speedup wording,
// the software HEVC/AV1 families get honest "slower than x264" wording),
// plus a probe-failure state so a degraded catalog is never silent.
function updateEncoderNote() {
  const note = $('exp-encoder-note');
  if (!note) return;
  const fmt = $('exp-format') ? $('exp-format').value : 'mp4';
  if (AUDIO_ONLY_FORMATS.has(fmt) || fmt === 'webm') {
    note.classList.add('hidden');
    note.textContent = '';
    return;
  }
  if (encoderCatalogError) {
    note.textContent = t('export.encoder.probefail', { error: encoderCatalogError });
    note.classList.remove('hidden');
    return;
  }
  const name = selectedEncoderName();
  const speed = HW_SPEED_NOTE[name];
  // libx264 (the reference) and any id without a note stay silent.
  if (!name || !speed) {
    note.classList.add('hidden');
    note.textContent = '';
    return;
  }
  if (HW_PREFERENCE_ALL.includes(name)) {
    note.textContent = t('export.note.hw', { name: HW_DISPLAY[name] || name, speed });
  } else {
    // Sprint 15D software families: honest "slower than x264" wording -
    // never imply a speedup (AV1 software encode is slow on CPU).
    note.textContent = t('export.note.sw', { name: encoderDisplayName(name), speed });
  }
  note.classList.remove('hidden');
}

// What exportJobs() puts into the job settings: null when the format cannot
// take an encoder (the row is hidden for webm/audio-only), else the concrete
// encoder id (+ validated preset when its row is visible).
function selectedEncoderForExport() {
  const fmt = $('exp-format') ? $('exp-format').value : 'mp4';
  if (AUDIO_ONLY_FORMATS.has(fmt) || fmt === 'webm') return null;
  const name = selectedEncoderName();
  if (!name) return null;
  const row = $('exp-preset-row');
  const presetSel = $('exp-preset');
  const preset = row && !row.classList.contains('hidden') && presetSel && presetSel.value
    ? presetSel.value
    : null;
  return { name, preset };
}

function exportExt() { return FMT_EXT[$('exp-format').value] || 'mp4'; }

function withExt(p, ext) {
  if (!p) return p;
  const slash = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/'));
  const dot = p.lastIndexOf('.');
  const base = dot > slash ? p.slice(0, dot) : p;
  return base + '.' + ext;
}

function withSuffix(p, suffix) {
  if (!p) return p;
  const slash = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/'));
  const dot = p.lastIndexOf('.');
  if (dot > slash) return p.slice(0, dot) + suffix + p.slice(dot);
  return p + suffix;
}

function projectAspect() { return state.project.width / state.project.height; }

function renderExportTargets() {
  const host = $('exp-targets');
  if (!host) return;
  host.innerHTML = '';
  const preset = state.project.preset;
  const defaults = new Set([preset === 'landscape720' ? 'hd720' : preset]);
  if (!EXPORT_TARGETS.some(t => t.id === preset)) {
    defaults.clear();
    const closest = EXPORT_TARGETS.find(t => Math.abs(t.width / t.height - projectAspect()) < 0.02);
    if (closest) defaults.add(closest.id);
  }
  if (!exportTargetState.size) {
    for (const t of EXPORT_TARGETS) exportTargetState.set(t.id, defaults.has(t.id));
  }
  for (const t of EXPORT_TARGETS) {
    const row = document.createElement('label');
    row.className = 'target-row' + (exportTargetState.get(t.id) ? ' on' : '');
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = !!exportTargetState.get(t.id);
    cb.addEventListener('change', () => {
      exportTargetState.set(t.id, cb.checked);
      row.classList.toggle('on', cb.checked);
      updateExportSummary();
    });
    const emoji = document.createElement('span');
    emoji.textContent = t.emoji;
    const label = document.createElement('span');
    label.textContent = t.label;
    const spec = document.createElement('span');
    spec.className = 'target-spec';
    spec.textContent = `${t.width}×${t.height}`;
    row.append(cb, emoji, label, spec);
    host.appendChild(row);
  }
}

function syncExportFormatUI() {
  const audioOnly = AUDIO_ONLY_FORMATS.has($('exp-format').value);
  const resRow = $('exp-resolution').closest('.prop-row');
  if (resRow) resRow.classList.toggle('hidden', audioOnly);
  const qRow = $('exp-quality').closest('.prop-row');
  if (qRow) qRow.classList.toggle('hidden', audioOnly);
  if (audioOnly) $('exp-custom-row').classList.add('hidden');
  else $('exp-custom-row').classList.toggle('hidden', $('exp-resolution').value !== 'custom');
  // Sprint 15B: the encoder selection is MP4/MOV-only (H.264 cannot ride
  // webm, and audio formats have no video codec at all).
  const encRow = $('exp-encoder-row');
  if (encRow) encRow.classList.toggle('hidden', audioOnly || $('exp-format').value === 'webm');
  if (audioOnly || $('exp-format').value === 'webm') {
    const presetRow = $('exp-preset-row');
    if (presetRow) presetRow.classList.add('hidden');
    const note = $('exp-encoder-note');
    if (note) { note.classList.add('hidden'); note.textContent = ''; }
  } else {
    refreshEncoderPresetUI();
    updateEncoderNote();
  }
  const out = $('exp-output');
  if (out.dataset.path) {
    const fixed = withExt(out.dataset.path, exportExt());
    out.textContent = fixed;
    out.dataset.path = fixed;
  }
  updateExportSummary();
}

function setResolutionSelect() {
  const p = state.project;
  const key = `${p.width}x${p.height}`;
  const sel = $('exp-resolution');
  if ([...sel.options].some(o => o.value === key)) sel.value = key;
  else {
    sel.value = 'custom';
    $('exp-custom-w').value = p.width;
    $('exp-custom-h').value = p.height;
  }
  $('exp-custom-row').classList.toggle('hidden', sel.value !== 'custom');
}

// ---------- Sprint 61B (task-107): Per-Platform Loudness GUI (research N37) ----------
// The S61-A engine (renderer/js/loudness.js - READ-ONLY this sprint) owns the
// target registry + arg shaping + parsing + the masterToTarget composer; this
// layer is the surface: platform chips + custom LUFS/TP inputs (export dialog
// → Finishing touches - the surface decision is documented in index.html),
// the export job contract, the one-click master and the measured readout.
//
// HOW THE SELECTED TARGET DRIVES THE EXPORT LOUDNORM (documented contract):
//   - resolveLoudTarget() resolves the picker through targetFor (a platform
//     id, or a {lufs,tp} object for custom) - the engine's repair rules own
//     the ranges (LUFS -40..-5, TP -9..0), so the GUI never clamps by hand.
//   - exportJobs() carries the resolved target on EVERY job's settings as
//     loudnormTarget + loudnessFilter (loudnormArgs - the byte-parity-pinned
//     shape), and the export summary names the armed target. The READ-ONLY
//     exporter's final-mix loudnorm stage is PINNED
//     (loudnorm=I=-14:TP=-1.5:LRA=11:linear=true - the byte-parity contract
//     with audiochain's loudnorm stage) and consumes only the boolean
//     loudnorm key, so the job-contract keys are the app-side carrier of the
//     platform target (queue restart snapshot + CLI/batch consumers + a
//     future exporter target-awareness read them). The AUDIBLE one-click
//     path this sprint is 💿 Master to target below.
//   - 💿 Master to target: masterToTarget() composes the platform filter
//     (single-pass, or two-pass when the session carries a usable
//     measurement), then setMix({loudnorm:true, loudnessTarget}) arms the
//     final-mix loudnorm stage AND persists the exact platform target on the
//     project mix in ONE undo step (setMix commit=true pushes history once).
//     The composed filter/mode/warnings land in the readout + a toast.
//   - 📏 Measure loudness: measureLoudnessArgs() is the measure contract
//     (ebur128=peak=true one-pass + the astats sample-peak/RMS cross-check).
//     The readout renders that contract, and when a measurement text is
//     available parseLoudnessMeasure turns it into integrated LUFS + true
//     peak vs the target, with readMeter (the S65-A metering engine,
//     READ-ONLY compose) cross-checking the SAME text. The measurement text
//     arrives through the ?dev=1 ingest hook (ingestLoudnessMeasure) - a
//     dedicated loudness-measure IPC is main.js/preload.js territory and out
//     of this sprint's write scope, so that hook is the seam the future
//     handler feeds (and today's automation surface). loudLastExportPath
//     (newest finished export, tracked in handleExportQueueEvent) is the
//     measure-source candidate the contract line names.
//
// SESSION STATE (documented): the picker selection is session-local - the
// default 'youtube' matches the -14/-1 social-streaming consensus the
// exporter's pinned stage approximates. master-to-target persists the target
// it armed on project.mix.loudnessTarget (validate.js fills MIX_DEFAULTS keys
// but never prunes unknown ones, so the extra key round-trips the .ncproj).

let loudPlatformId = 'youtube';  // selected chip: a LOUDNESS_TARGET_IDS id ('custom' reveals the LUFS/TP inputs)
let loudMeasureText = null;      // session measure text (the dev ingest hook feeds it; a future measure IPC would too)
let loudLastExportPath = null;   // session: newest finished export path (the measure-source candidate)

// Typographic-minus dB formatting for interpolated strings (the house strings
// carry −14, not -14; the engine values stay plain numbers everywhere else).
const loudDb = (n) => (Number.isFinite(n) && n < 0 ? '−' + Math.abs(n) : String(n));

// The chip set = the frozen registry ids in order ('custom' rides last - the
// LUFS/TP inputs are its surface). LOUDNESS_TARGET_IDS is frozen, so the row
// is deterministic.
function loudChipIds() { return LOUDNESS_TARGET_IDS.slice(); }

// Resolve the picker into a canonical target (loudness.js targetFor rules).
// opts rides through (the warnings array): the picker inputs carry the
// engine's ranges as min/max and repair silently; the action handlers surface
// any repair warnings as toasts.
function resolveLoudTarget(opts = {}) {
  if (loudPlatformId === 'custom') {
    return targetFor({
      lufs: parseFloat($('exp-loud-lufs').value),
      tp: parseFloat($('exp-loud-tp').value)
    }, opts);
  }
  return targetFor(loudPlatformId, opts);
}

// Full-literal key maps (the i18n.test t() scan reads literal keys only -
// the PRIO_TEXT / LOUDNESS-family precedent): registry id / policy / master
// mode -> catalog key. The registry labels stay the English brand names; the
// catalog carries the product terms - 播客 for Podcast, 广播（EBU R128）
// for Broadcast, 自定义 for the custom target.
const LOUD_PLATFORM_KEYS = {
  youtube: 'loud.platform.youtube', appleMusic: 'loud.platform.appleMusic',
  podcast: 'loud.platform.podcast', spotify: 'loud.platform.spotify',
  tiktok: 'loud.platform.tiktok', broadcast: 'loud.platform.broadcast',
  custom: 'loud.platform.custom'
};
const LOUD_POLICY_KEYS = {
  'attenuate-only': 'loud.policy.attenuate-only',
  normalize: 'loud.policy.normalize'
};
const LOUD_MODE_KEYS = {
  'single-pass': 'loud.master.mode.single-pass',
  'two-pass': 'loud.master.mode.two-pass'
};

// Localized platform label; an id outside the map (the engine's 'default'
// fallback platform can only arrive through junk input the picker never
// sends) falls back to the engine's own label.
function loudPlatformLabel(id, fallback) {
  const key = LOUD_PLATFORM_KEYS[id];
  return key ? t(key) : (fallback != null ? String(fallback) : String(id));
}
const loudPolicyLabel = (policy) => t(LOUD_POLICY_KEYS[policy] || LOUD_POLICY_KEYS.normalize);
const loudModeLabel = (mode) => t(LOUD_MODE_KEYS[mode] || LOUD_MODE_KEYS['single-pass']);

// Build the chip row once (wireLoudTarget): one toggle button per registry
// id. aria-pressed is the selected state (native buttons + the container's
// group role - the S59-B keyboard/AT contract).
function renderLoudChips() {
  const host = $('exp-loud-chips');
  if (!host || host.childElementCount) return; // built once per app session
  for (const id of loudChipIds()) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'loud-chip';
    b.dataset.loudPlatform = id;
    b.textContent = loudPlatformLabel(id);
    b.setAttribute('aria-pressed', String(id === loudPlatformId));
    b.addEventListener('click', () => {
      loudPlatformId = id;
      updateLoudTargetUI();
    });
    host.appendChild(b);
  }
}

// Picker state → DOM: chip selection, custom-row visibility, the summary
// line, then the export summary (the armed target names itself there too).
function updateLoudTargetUI() {
  const host = $('exp-loud-chips');
  if (host) {
    for (const b of host.querySelectorAll('.loud-chip')) {
      const on = b.dataset.loudPlatform === loudPlatformId;
      b.setAttribute('aria-pressed', String(on));
      b.classList.toggle('active', on);
    }
  }
  const custom = $('exp-loud-custom');
  if (custom) custom.classList.toggle('hidden', loudPlatformId !== 'custom');
  const target = resolveLoudTarget();
  const sum = $('exp-loud-target-sum');
  if (sum) {
    sum.textContent = t('loud.summary', {
      label: loudPlatformLabel(target.platform, target.label),
      lufs: loudDb(target.lufs), tp: loudDb(target.tp),
      policy: loudPolicyLabel(target.policy)
    });
  }
  updateExportSummary();
}

// 💿 Master to target: compose (masterToTarget) + arm (setMix) in ONE undo
// step. opts.measurement = the session measure text when present (the engine
// decides single-pass vs two-pass and carries its warnings in the result).
function masterToTargetNow() {
  const inputWarnings = [];
  const target = resolveLoudTarget({ warnings: inputWarnings });
  const res = masterToTarget(target, loudMeasureText ? { measurement: loudMeasureText } : {});
  // ONE undo step: setMix(commit=true) pushes history once for BOTH keys -
  // loudnorm:true arms the final-mix stage, loudnessTarget persists the
  // exact platform target (platform/lufs/tp/lra/policy + the composed mode).
  setMix({
    loudnorm: true,
    loudnessTarget: {
      platform: target.platform, lufs: target.lufs, tp: target.tp,
      lra: target.lra, policy: target.policy, mode: res.mode
    }
  });
  $('exp-loudnorm').checked = true;
  updateExportSummary();
  renderLoudReadout(target, res);
  const warns = inputWarnings.concat(res.warnings);
  toast(t('loud.master.done', {
    label: loudPlatformLabel(target.platform, target.label),
    lufs: loudDb(target.lufs), tp: loudDb(target.tp),
    mode: loudModeLabel(res.mode)
  }), warns.length ? 'warn' : 'good', 5200);
  setStatus(t('loud.master.status', { label: loudPlatformLabel(target.platform, target.label) }));
  // Engine warnings surface verbatim (the S57-B stance) - one toast each.
  for (const w of warns) toast(w, 'warn', 6500);
}

// 📏 Measure loudness: render the readout (measure contract + verdict when a
// measurement text is available). The button itself runs no process - the
// measure contract it shows is the exact argv a measure IPC would splice
// (measureLoudnessArgs), and the verdict parses whatever text the session
// carries (the ?dev=1 ingest hook feeds it today).
function measureLoudnessNow() {
  renderLoudReadout(resolveLoudTarget(), null);
  const hasText = typeof loudMeasureText === 'string' && loudMeasureText.trim() !== '';
  setStatus(hasText ? t('loud.measure.status.done') : t('loud.measure.status.nosrc'));
}

// The readout row (t()-at-render dynamic text - no data-i18n): the composed
// master filter (when master-to-target just ran), the measure contract, and
// the measurement verdict (parseLoudnessMeasure) with the S65-A readMeter
// cross-check of the SAME text (ebur128 agreement + the astats sample-peak
// note - astats measures no LUFS, its peak is a SAMPLE peak, never true peak;
// the loudness.js header documents the unit split).
function renderLoudReadout(target, res) {
  const out = $('exp-loud-measure-out');
  if (!out) return;
  out.classList.remove('hidden');
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const lines = [];
  if (res) {
    lines.push(`<div class="loud-line">${esc(t('loud.master.composed', { mode: loudModeLabel(res.mode), filter: res.filter }))}</div>`);
  }
  const contract = measureLoudnessArgs();
  lines.push(`<div class="loud-line loud-contract">${esc(t('loud.measure.contract', { src: loudLastExportPath || t('loud.measure.src.timeline'), filter: contract.filter, cross: contract.crossCheckFilter }))}</div>`);
  if (typeof loudMeasureText === 'string' && loudMeasureText.trim() !== '') {
    const m = parseLoudnessMeasure(loudMeasureText);
    const crossE = readMeter('ebur128', loudMeasureText);
    const crossA = readMeter('astats', loudMeasureText);
    if (m.integratedLufs !== null) {
      lines.push(`<div class="loud-line">${esc(t('loud.measure.reading', { lufs: m.integratedLufs, tp: m.truePeak === null ? '—' : m.truePeak }))}</div>`);
      const d = m.integratedLufs - target.lufs;
      const verdictKey = Math.abs(d) <= 0.5 ? 'loud.measure.delta.on'
        : (d > 0 ? 'loud.measure.delta.over' : 'loud.measure.delta.under');
      lines.push(`<div class="loud-line">${esc(t('loud.measure.verdict', { delta: t(verdictKey, { d: Math.abs(d).toFixed(1) }), policy: loudPolicyLabel(target.policy) }))}</div>`);
      if (m.truePeak !== null) {
        lines.push(`<div class="loud-line">${esc(t(m.truePeak <= target.tp ? 'loud.measure.tp.ok' : 'loud.measure.tp.over', { tp: m.truePeak, targetTp: loudDb(target.tp) }))}</div>`);
      }
    } else {
      lines.push(`<div class="loud-line loud-muted">${esc(t('loud.measure.nodata'))}</div>`);
    }
    const agree = crossE.lufs === m.integratedLufs && crossE.peak === m.truePeak;
    lines.push(`<div class="loud-line">${esc(t('loud.measure.cross', { lufs: crossE.lufs === null ? '—' : crossE.lufs, peak: crossE.peak === null ? '—' : crossE.peak, agree: t(agree ? 'loud.measure.cross.agree' : 'loud.measure.cross.diff') }))}</div>`);
    if (crossA.peak !== null) {
      lines.push(`<div class="loud-line loud-muted">${esc(t('loud.measure.samplepeak', { peak: crossA.peak, rms: crossA.rms === null ? '—' : crossA.rms }))}</div>`);
    }
    if (m.source) {
      lines.push(`<div class="loud-line loud-muted">${esc(t('loud.measure.source', { source: m.source }))}</div>`);
    }
  } else {
    lines.push(`<div class="loud-line loud-muted">${esc(t('loud.measure.nosrc'))}</div>`);
  }
  out.innerHTML = lines.join('');
}

// ?dev=1 ingest seam: feed raw ffmpeg loudness-measure output (ebur128
// stderr text, or an astats / loudnorm-json capture) and the readout renders
// the verdict immediately (when the export modal is open). A dedicated
// loudness-measure IPC (main.js/preload.js - out of this sprint's write
// scope) will feed the same state; this hook is its seam + today's
// automation surface. Returns true when the session now carries a reading.
function ingestLoudnessMeasure(text) {
  loudMeasureText = (typeof text === 'string' && text.trim() !== '') ? text : null;
  if (!$('export-modal').classList.contains('hidden')) {
    renderLoudReadout(resolveLoudTarget(), null);
  }
  return loudMeasureText !== null;
}

// The picker wiring rides wireExport (one funnel): chips + custom inputs +
// the two action buttons.
function wireLoudTarget() {
  renderLoudChips();
  $('exp-loud-lufs').addEventListener('input', updateLoudTargetUI);
  $('exp-loud-tp').addEventListener('input', updateLoudTargetUI);
  $('exp-loud-master').addEventListener('click', masterToTargetNow);
  $('exp-loud-measure').addEventListener('click', measureLoudnessNow);
  updateLoudTargetUI();
}

function openExportModal(fromStudio = false) {
  // No isExporting() guard any more: the background queue accepts more jobs
  // while renders are running - that is the whole point of Sprint 8B.
  if (timelineDuration() <= 0) { toast(t('export.empty'), 'warn'); return; }
  if (fromStudio) switchTab('project');
  renderExportTargets();
  setResolutionSelect();
  $('exp-loudnorm').checked = !!(state.project.mix && state.project.mix.loudnorm);
  // Sprint 61B (task-107): re-sync the loudness target picker (chips +
  // summary + the armed-target line in the export summary).
  renderLoudChips();
  updateLoudTargetUI();
  $('exp-ducking').checked = !!(state.project.mix && state.project.mix.ducking);
  $('exp-fit').value = '';
  $('exp-batch').checked = false;
  syncExportFormatUI();
  $('export-modal').classList.remove('hidden');
  $('exp-output').textContent = t('export.output.choose');
  $('exp-output').dataset.path = '';
  updateExportSummary();
  // Sprint 15B: encoder catalog (media:encoders IPC, cached per app session
  // in main.js). The modal opens immediately with the static Auto/x264
  // options; when the probe lands, the selects refill. A failed probe keeps
  // the graceful Auto/x264 state and says so in the note line.
  loadEncoderCatalog().then(() => {
    populateEncoderSelect();
    refreshEncoderPresetUI();
    updateEncoderNote();
    updateExportSummary();
  });
}
function closeExportModal() { $('export-modal').classList.add('hidden'); }

function resolutionForExport() {
  const res = $('exp-resolution').value;
  if (res === 'custom') {
    return {
      width: clamp(parseInt($('exp-custom-w').value) || state.project.width, 2, 16384),
      height: clamp(parseInt($('exp-custom-h').value) || state.project.height, 2, 16384)
    };
  }
  const [w, h] = res.split('x').map(Number);
  return { width: w || state.project.width, height: h || state.project.height };
}

function fpsForExport() {
  if ($('exp-fps').value === 'source') {
    let fps = 0;
    for (const m of state.project.media) {
      if (m.hasVideo && m.fps > 0) fps = Math.max(fps, m.fps);
    }
    if (!(fps > 0)) fps = state.project.fps || 30;
    return clamp(Math.round(fps), 1, 120);
  }
  return parseFloat($('exp-fps').value) || state.project.fps || 30;
}

function updateExportSummary() {
  const el = $('exp-summary');
  if (!el) return;
  const { width, height } = resolutionForExport();
  const fmt = $('exp-format').value.toUpperCase();
  const audioOnly = AUDIO_ONLY_FORMATS.has($('exp-format').value);
  const parts = [];
  if (audioOnly) parts.push(`<b>${fmt}</b> audio only`);
  else parts.push(`<b>${width}×${height}</b> · ${fpsForExport()} fps · ${fmt}`);
  parts.push(`${$('exp-quality').value} quality`);
  // Sprint 15B: name the encoder when it is not the default x264.
  // Sprint 15D: the lookup covers the software families too (HW + SW names).
  const encName = selectedEncoderName();
  if (encName && encName !== 'libx264') parts.push(encoderDisplayName(encName));
  // Sprint 61B (task-107): the summary names the ARMED platform target (the
  // loudnorm checkbox + picker pair). The exporter's pinned final-mix stage
  // shape stays byte-parity with audiochain - the target rides the job
  // contract (exportJobs) + the master-to-target path.
  if ($('exp-loudnorm').checked) {
    const lt = resolveLoudTarget();
    parts.push(t('loud.summary.short', { lufs: loudDb(lt.lufs), tp: loudDb(lt.tp), label: loudPlatformLabel(lt.platform, lt.label) }));
  }
  if ($('exp-ducking').checked) {
    // Sprint 62B (task-110): the summary keeps the shipped 'auto-ducking'
    // literal while the editor state IS the default (byte-stability: an
    // untouched editor changes nothing anywhere); an edited ducking model
    // names its own numbers there instead.
    const dm = normalizeDucking(dkState);
    const dmDefault = dm.threshold === DUCKING_DEFAULTS.threshold && dm.ratio === DUCKING_DEFAULTS.ratio
      && dm.attack === DUCKING_DEFAULTS.attack && dm.release === DUCKING_DEFAULTS.release
      && dm.sidechainSource === DUCKING_DEFAULTS.sidechainSource;
    parts.push(dmDefault ? 'auto-ducking' : t('export.ducking.edited', {
      threshold: dm.threshold, ratio: dm.ratio, attack: dm.attack, release: dm.release
    }));
  }
  // Sprint 63B (task-111): the summary names the APPLIED repair state - the
  // tracks whose persisted repair model carries at least one enabled repair
  // (the editor state rides through 💾 Apply first, the acb/dk stance). The
  // untouched project adds nothing (the byte-stability stance).
  const repTracks = arpAppliedTrackCount();
  if (repTracks) parts.push(t('export.repairs', { tracks: repTracks }));
  // Sprint 64B (task-112): the summary names the APPLIED mastering state -
  // the tracks whose persisted mastering model carries an applied master (the
  // editor state rides through 💾 Apply first, the acb/arp stance). The
  // untouched project adds nothing (the byte-stability stance).
  const mstApplied = mstAppliedTrackCount();
  if (mstApplied) parts.push(t('export.mastering', { tracks: mstApplied }));
  if ($('exp-fit').value) parts.push('fit: ' + $('exp-fit').value);
  const extras = [...exportTargetState.entries()].filter(([id, on]) => on && EXPORT_TARGETS.find(t => t.id === id)).map(([id]) => EXPORT_TARGETS.find(t => t.id === id));
  if ($('exp-batch').checked && extras.length) parts.push(`+${extras.length} extra size${extras.length === 1 ? '' : 's'}`);
  el.innerHTML = parts.join(' · ');
}

function exportJobs(outPath) {
  const format = $('exp-format').value;
  const ext = FMT_EXT[format] || 'mp4';
  const quality = $('exp-quality').value;
  const fps = fpsForExport();
  const { width, height } = resolutionForExport();
  const base = {
    quality, format,
    loudnorm: $('exp-loudnorm').checked,
    ducking: $('exp-ducking').checked
  };
  // Sprint 61B (task-107): the platform target rides EVERY job's settings -
  // loudnormTarget (the resolved canonical target from targetFor) +
  // loudnessFilter (loudnormArgs, the byte-parity-pinned loudnorm shape).
  // The READ-ONLY exporter consumes only the boolean loudnorm key (its
  // final-mix stage is pinned to the audiochain-parity shape); these keys are
  // the app-side job contract - the queue restart snapshot, the CLI/batch
  // consumers and a future exporter target-awareness read them, and the
  // tests pin the shape here. The AUDIBLE platform-target path is the
  // master-to-target action (masterToTargetNow below).
  const loudTarget = resolveLoudTarget();
  base.loudnormTarget = {
    platform: loudTarget.platform, label: loudTarget.label,
    lufs: loudTarget.lufs, tp: loudTarget.tp, lra: loudTarget.lra,
    policy: loudTarget.policy
  };
  base.loudnessFilter = loudnormArgs(loudTarget);
  // Sprint 62B (task-110): the ducking editor state rides EVERY job's
  // settings - duckingParams (the normalized model: DUCKING_SCHEMA keys,
  // junk-repaired by normalizeDucking) + duckingFilter (duckingFilterArgs,
  // the byte-parity sidechaincompress shape). INTEGRATION SEAM (documented
  // loudly, S61-B carrier precedent): the READ-ONLY exporter's final-mix
  // ducking stage is the SHIPPED hardcoded sidechaincompress (threshold=0.05
  // linear - functionally identical to the model's -26 dB default, see the
  // ducking.js header) and consumes only the boolean ducking key, so the
  // carrier keys are the app-side contract - the queue restart snapshot, the
  // CLI/batch consumers and a future exporter ducking-awareness read them -
  // and exporter.js is NOT modified. With NO editor state the model is
  // exactly DUCKING_DEFAULTS and the shipped ducking stays the default
  // behaviour (the engine's byte-stability contract).
  const duckModel = normalizeDucking(dkState);
  base.duckingParams = { ...duckModel };
  base.duckingFilter = duckingFilterArgs(duckModel);
  // Sprint 63B (task-111): the applied repair state rides EVERY job's
  // settings - audioRepairs ({ trackId: canonical model } for every track
  // with at least one enabled repair) + audioRepairFilters ({ trackId: the
  // composeRepairChains repair half } - the string that slots IN FRONT of
  // the chain splice; repairs + ',' + chainToFilters(chain) is EXACTLY
  // composeWithAudioChain's output). INTEGRATION SEAM (documented loudly,
  // S61-B/S62-B carrier precedent): the READ-ONLY exporter splices
  // chainToFilters(project.audioChains[trackId]) per track and knows nothing
  // of repairs, so the carrier keys are the app-side contract - the queue
  // restart snapshot, the CLI/batch consumers and a future exporter
  // repair-awareness read them - and exporter.js is NOT modified. Projects
  // with no applied repair carry NEITHER key (the legacy byte-stability
  // contract, the audioChains "key absent until first write" precedent).
  const repCarriers = repairExportCarriers();
  if (repCarriers) {
    base.audioRepairs = repCarriers.repairs;
    base.audioRepairFilters = repCarriers.filters;
  }
  // Sprint 64B (task-112): the applied mastering state rides EVERY job's
  // settings - audioMastering ({ trackId: canonical model } for every track
  // with an applied master) + audioMasteringFilters ({ trackId: the composed
  // masteringChainToFilters string - EQ -> compressor -> limiter -> loudnorm,
  // the S61 target composed in via applyMasteringTarget). INTEGRATION SEAM
  // (documented loudly, S61-B/S62-B/S63-B carrier precedent): the READ-ONLY
  // exporter splices chainToFilters(project.audioChains[trackId]) per track,
  // and the mastered graph's alimiter stage is OUTSIDE the S40-B stage
  // vocabulary (audiochain.normalizeChain would DROP it), so the mastered
  // chain cannot ride project.audioChains - the carrier keys are the app-side
  // contract (the queue restart snapshot, the CLI/batch consumers and a
  // future exporter mastering-awareness read them) and exporter.js is NOT
  // modified. Projects with no applied master carry NEITHER key (the legacy
  // byte-stability contract, the audioChains "key absent until first write"
  // precedent).
  const mstCarriers = mstExportCarriers();
  if (mstCarriers) {
    base.audioMastering = mstCarriers.models;
    base.audioMasteringFilters = mstCarriers.filters;
  }
  // Sprint 15B: encoder selection rides in the job settings (exporter.js
  // builds the argv segment; 'auto' is resolved to a concrete id already).
  const enc = selectedEncoderForExport();
  if (enc) {
    base.encoder = enc.name;
    if (enc.preset) base.encoderPreset = enc.preset;
  }
  const primaryFit = $('exp-fit').value || null;
  const jobs = [{ path: withExt(outPath, ext), settings: { ...base, width, height, fps, fitOverride: primaryFit } }];
  if ($('exp-batch').checked) {
    const seen = new Set([`${width}x${height}`]);
    const usedPaths = new Set([jobs[0].path]);
    for (const t of EXPORT_TARGETS) {
      if (!exportTargetState.get(t.id)) continue;
      const key = `${t.width}x${t.height}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const aspectDiffers = Math.abs((t.width / t.height) - projectAspect()) > 0.02;
      // A target whose suffix is empty (youtube) resolves to the primary render's
      // path; de-duplicate by output path so the batch never overwrites it.
      let path = withSuffix(withExt(outPath, ext), t.ext);
      if (usedPaths.has(path)) path = withSuffix(withExt(outPath, ext), '_' + t.id);
      usedPaths.add(path);
      jobs.push({
        path,
        settings: {
          ...base,
          width: t.width,
          height: t.height,
          fps: t.fps || fps,
          fitOverride: primaryFit || (aspectDiffers ? 'blur' : null)
        },
        label: t.label
      });
    }
  }
  return jobs;
}

function baseName(p) {
  const s = String(p || '');
  const slash = Math.max(s.lastIndexOf('\\'), s.lastIndexOf('/'));
  return slash >= 0 ? s.slice(slash + 1) : s;
}

// Queue entry point: every render (primary + batch targets) becomes one queue
// job; the dialog closes and editing continues while they render.
function startExport() {
  const outPath = $('exp-output').dataset.path;
  if (!outPath) { toast(t('export.needoutput'), 'warn'); return; }
  const jobs = exportJobs(outPath);
  closeExportModal();
  const specs = jobs.map((j) => ({
    label: j.label || baseName(j.path),
    path: j.path,
    settings: j.settings
  }));
  // Sprint 53B (task-96): the v2 funnel - jobs join the scheduler pool
  // (priority + dependsOn meta) instead of the exporter directly.
  enqueueQueueJobs(specs);
  setStatus(specs.length > 1
    ? t('queue.status.many', { n: specs.length })
    : t('queue.status.one'));
  toast(specs.length > 1
    ? t('queue.toast.many', { n: specs.length })
    : t('queue.toast.one'), 'info', 3200);
}

// ---------- background export queue dock (UI) ----------
// exporter.js owns the queue model (serialized renders); this layer renders it.
let queueDrainPending = []; // finished paths since the last drain celebration

// ---------- Sprint 53B (task-96): Render Queue v2 - priority + dependencies ----------
// The S53-A engine (queueModel.js, READ-ONLY) owns the pure model:
// QUEUE_PRIORITIES / normalizePriority / orderJobs / resolveDependencies /
// blockedBy. This layer wires it into the S8 dock WITHOUT touching
// exporter.js (out of write scope): the serial pump in there picks the first
// 'queued' job in ARRAY order and its array is module-private (no reorder /
// dequeue API). The app-side runner therefore works like this:
//
//   - every app-side enqueue rides the enqueueQueueJobs() funnel: the job
//     joins the scheduler pool (schedPending, ids 'eqs-N') WITH its priority
//     + dependsOn meta, and is NOT handed to the exporter yet.
//   - schedPump() is the runner: resolveDependencies() over the pool (Kahn
//     order - dependency-valid AND priority-aware) picks the head; the head
//     goes to the real enqueueExports() only while the exporter has nothing
//     queued/rendering in flight (the pump renders one job at a time
//     anyway), so execution order == resolver order exactly, including
//     late-arriving high-priority jobs.
//   - CYCLE CONTRACT: resolveDependencies ok:false (any cycle, self-dep
//     included) shows the cycle error in the dock (#eq-cycle-error) + a
//     toast and hands NOTHING over until the user removes/changes an edge -
//     the queue "runs nothing" per the engine contract. A job already
//     rendering when the cycle appears cannot be un-rendered; the refusal
//     covers everything the scheduler still controls.
//   - display order = orderJobs() (priority tiers, stable within a tier);
//     the "waiting on ..." hint = blockedBy() over settled ids.
//   - MISSING-DEP alignment: resolver input is the pool only; edges to ids
//     outside the pool are stripped BEFORE the resolver sees them (a
//     settled live job's dep is satisfied/gone - it must not deadlock the
//     pool; a live-active dep is covered by the serial handoff gate, which
//     never hands a head while the exporter has a queued/rendering job).
//   - COMMITTED-JOB caveat (documented choice): a job already handed to the
//     exporter cannot be recalled (no dequeue API). Priority/dependency
//     edits on it still persist + shape display, but cannot gate a render
//     that already started - the dock control carries that title.
//   - ui-prefs persistence (S35) carries priority + dependsOn; OLD
//     snapshots without the fields load with the engine defaults
//     (normalizePriority -> 'normal', dependsOn -> []) - see
//     normalizePersistedQueue.
let schedPending = [];   // [{ id, label, path, settings, project, priority, dependsOn }] - never auto-run without schedPump
let schedSeq = 0;
let queueCycle = null;   // { error, cycle } - the engine's ok:false refusal, live
const PRIO_TEXT = { high: 'queue.prio.high', normal: 'queue.prio.normal', low: 'queue.prio.low' };

// One enqueue funnel: every app-side render request lands here with its
// optional priority/dependsOn meta (extra spec fields are the engine's
// unknowns - enqueueExports only reads label/path/settings/project).
function enqueueQueueJobs(specs) {
  let added = 0;
  for (const s of Array.isArray(specs) ? specs : []) {
    if (!s || typeof s !== 'object' || Array.isArray(s)) continue;
    if (typeof s.path !== 'string' || !s.path || !s.settings) continue;
    const dependsOn = [];
    if (Array.isArray(s.dependsOn)) {
      const seen = new Set();
      for (const d of s.dependsOn) {
        if (typeof d !== 'string' || !d.trim() || seen.has(d.trim())) continue;
        seen.add(d.trim());
        dependsOn.push(d.trim());
      }
    }
    schedPending.push({
      id: 'eqs-' + (++schedSeq),
      label: typeof s.label === 'string' && s.label ? s.label : s.path,
      path: s.path,
      settings: s.settings,
      project: (s.project && typeof s.project === 'object') ? s.project : null,
      priority: normalizePriority(s.priority),
      dependsOn
    });
    added++;
  }
  if (added) {
    schedPump();
    showExportDock();
    renderQueueDock();
    scheduleQueuePersist();
  }
  return added;
}

// Resolver input = the pool only (the stripping is documented in the header
// note above). Returns the verdict mapped back onto the REAL pool entries.
function schedResolve() {
  const poolIds = new Set(schedPending.map(p => p.id));
  const view = schedPending.map(p => ({ ...p, dependsOn: p.dependsOn.filter(d => poolIds.has(d)) }));
  const res = resolveDependencies(view);
  const byId = new Map(schedPending.map(p => [p.id, p]));
  return {
    ok: res.ok,
    error: res.error || null,
    cycle: res.cycle || null,
    warnings: res.warnings.slice(),
    order: res.ok ? res.order.map(j => byId.get(j.id)).filter(Boolean) : []
  };
}

function setQueueCycleError(res) {
  queueCycle = { error: res.error, cycle: res.cycle };
  const banner = $('eq-cycle-error');
  if (banner) {
    banner.textContent = t('queue.cycle.error', { cycle: (res.cycle || []).join(' → ') }) + ' ' + t('queue.cycle.fix');
    banner.classList.remove('hidden');
  }
  toast(t('queue.cycle.error', { cycle: (res.cycle || []).join(' → ') }), 'bad', 8000);
  renderQueueDock();
}

function clearQueueCycleError() {
  if (!queueCycle) return;
  queueCycle = null;
  const banner = $('eq-cycle-error');
  if (banner) { banner.textContent = ''; banner.classList.add('hidden'); }
}

// The runner: hand the resolver's head to the exporter when the serial gate
// is clear. Called from every structural queue event, the enqueue funnel and
// every meta edit - so the pump can never sit idle while a ready job waits.
function schedPump() {
  // CYCLE CONTRACT: hand NOTHING over while the engine refuses the pool.
  if (queueCycle) return;
  if (!schedPending.length) return;
  const live = getExportQueue();
  if (live.some(j => j.status === 'queued' || j.status === 'rendering')) return; // serial: one job in flight
  const res = schedResolve();
  if (!res.ok) { setQueueCycleError(res); return; }
  const head = res.order[0];
  if (!head) return;
  schedPending.splice(schedPending.indexOf(head), 1);
  const spec = { label: head.label, path: head.path, settings: head.settings };
  if (head.project) spec.project = head.project;
  const [id] = enqueueExports([spec]);
  // Stamp the meta on the exporter's job object (a SHARED reference from
  // getExportQueue) so the dock rows + the ui-prefs snapshot see it.
  const job = getExportQueue().find(j => j.id === id);
  if (job) { job.priority = head.priority; job.dependsOn = head.dependsOn.slice(); }
  renderQueueDock();
  scheduleQueuePersist();
}

// After a meta edit: re-check the cycle verdict (an edited edge may fix or
// create one), then resume the pump.
function rescheduleQueue() {
  if (queueCycle) {
    const res = schedResolve();
    if (!res.ok) { setQueueCycleError(res); return; } // refresh the banner path
    clearQueueCycleError();
  }
  schedPump();
  renderQueueDock();
  scheduleQueuePersist();
}

// The dock's per-job priority/dependency controls land here. Pool ids are
// 'eqs-N'; live ids are the exporter's 'eqj-N'. A self-dependency is dropped
// at the UI (an instant 1-node cycle); the engine would refuse it anyway.
function editQueueJobMeta(id, patch) {
  const pending = schedPending.find(p => p.id === id);
  if (pending) {
    if (patch.priority !== undefined) pending.priority = normalizePriority(patch.priority);
    if (patch.dependsOn !== undefined) {
      pending.dependsOn = [...new Set(
        (Array.isArray(patch.dependsOn) ? patch.dependsOn : [])
          .filter(d => typeof d === 'string' && d.trim() && d.trim() !== id)
      )];
    }
    rescheduleQueue();
    return;
  }
  const live = getExportQueue().find(j => j.id === id);
  if (!live) return;
  // COMMITTED-JOB caveat: the edit persists + shapes display, but it cannot
  // gate a render the exporter already took (documented in the header note).
  if (patch.priority !== undefined) live.priority = normalizePriority(patch.priority);
  if (patch.dependsOn !== undefined) {
    live.dependsOn = [...new Set(
      (Array.isArray(patch.dependsOn) ? patch.dependsOn : [])
        .filter(d => typeof d === 'string' && d.trim() && d.trim() !== id)
    )];
  }
  scheduleQueuePersist();
  renderQueueDock();
}

// Cancel a waiting (pool) job - the held-row ✕.
function cancelHeldJob(id) {
  const idx = schedPending.findIndex(p => p.id === id);
  if (idx < 0) return;
  schedPending.splice(idx, 1);
  rescheduleQueue();
}

// Label for a dep chip / waiting hint: pool first, then the live queue; a
// gone id shows raw (the resolver's MISSING-DEP policy drops the edge).
function queueJobLabel(id) {
  const p = schedPending.find(x => x.id === id);
  if (p) return p.label;
  const j = getExportQueue().find(x => x.id === id);
  if (j) return j.label;
  return id;
}

// blockedBy() drives the "waiting on ..." hint: deps whose target has
// settled for good (done/canceled/failed live jobs) count as satisfied, so
// only still-live targets surface as waiting.
function queueWaitingIds(job) {
  const settled = new Set(
    getExportQueue()
      .filter(j => j.status === 'done' || j.status === 'canceled' || j.status === 'failed')
      .map(j => j.id)
  );
  return blockedBy(job, settled);
}

// Merged dock render: the scheduler pool (held rows) + the live exporter
// queue. Display order = orderJobs() (priority tiers, stable within a tier)
// over the ACTIVE set; finished live rows follow in queue order.
function renderQueueDock() {
  const live = getExportQueue();
  const active = orderJobs([
    ...schedPending.map(p => ({ ...p, status: 'held', pct: 0 })),
    ...live.filter(j => j.status === 'queued' || j.status === 'rendering')
  ]);
  const finished = live.filter(j => j.status !== 'queued' && j.status !== 'rendering');
  renderExportQueue([...active, ...finished]);
  if (!active.length && !finished.length) {
    // nothing left to show: keep the count chip empty (the dock-hide check
    // in handleExportQueueEvent closes it on the next structural event)
    const count = $('eq-count');
    if (count) count.textContent = '';
  }
  const cancelAll = $('eq-cancel-all');
  if (cancelAll) cancelAll.disabled = !(active.length || live.length);
}

function showExportDock() {
  const dock = $('export-queue');
  if (dock) dock.classList.remove('hidden');
}

function hideExportStatusBar() {
  const st = $('status-export');
  if (st) st.classList.add('hidden');
}

// S26-B: key-driven queue-state chips (the house t() contract).
// S35 (task-71 item 4): 'interrupted' marks jobs restored from the ui-prefs
// queue snapshot after a restart (they never auto-resume).
const EQ_STATE_TEXT = {
  queued: 'queue.state.queued', rendering: 'queue.state.rendering', done: 'queue.state.done',
  canceled: 'queue.state.canceled', failed: 'queue.state.failed', interrupted: 'queue.state.interrupted',
  // Sprint 53B (task-96): the scheduler-pool rows - waiting for their turn
  // (priority order + dependency blocking) or for a dep to finish.
  held: 'queue.state.held'
};

// S53-B: the per-row priority select + dependency chips/picker. Built for
// EVERY queue row (held + live); the engine keys (PRIO_TEXT) keep t() calls
// literal for the i18n extraction tests.
function buildQueueRowControls(job) {
  const ctl = document.createElement('div');
  ctl.className = 'eq-ctl';
  if (job.status !== 'held') ctl.title = t('queue.committed.title');

  // priority: a 3-option select over the frozen QUEUE_PRIORITIES tiers
  const prio = document.createElement('select');
  prio.className = 'eq-prio';
  prio.setAttribute('aria-label', t('queue.prio.aria', { label: job.label }));
  prio.title = t('queue.prio.title');
  const cur = normalizePriority(job.priority);
  for (const p of QUEUE_PRIORITIES) {
    const opt = document.createElement('option');
    opt.value = p;
    opt.textContent = t(PRIO_TEXT[p]);
    if (p === cur) opt.selected = true;
    prio.appendChild(opt);
  }
  prio.addEventListener('change', () => editQueueJobMeta(job.id, { priority: prio.value }));
  ctl.appendChild(prio);

  // dependency chips: one per current dep, ✕ removes it
  const deps = Array.isArray(job.dependsOn) ? job.dependsOn : [];
  if (deps.length) {
    const chips = document.createElement('span');
    chips.className = 'eq-dep-chips';
    for (const depId of deps) {
      const chip = document.createElement('span');
      chip.className = 'eq-dep-chip';
      chip.textContent = queueJobLabel(depId);
      chip.title = queueJobLabel(depId);
      const rm = document.createElement('button');
      rm.className = 'eq-dep-rm';
      rm.textContent = '✕';
      rm.setAttribute('aria-label', t('queue.dep.remove.aria', { dep: queueJobLabel(depId) }));
      rm.title = t('queue.dep.remove.title');
      rm.addEventListener('click', () => editQueueJobMeta(job.id, { dependsOn: deps.filter(d => d !== depId) }));
      chip.appendChild(rm);
      chips.appendChild(chip);
    }
    ctl.appendChild(chips);
  }

  // dependency picker: "depends on…" + every OTHER pool/live-active job id
  const pick = document.createElement('select');
  pick.className = 'eq-dep-pick';
  pick.setAttribute('aria-label', t('queue.dep.aria', { label: job.label }));
  pick.title = t('queue.dep.title');
  const ph = document.createElement('option');
  ph.value = '';
  ph.textContent = t('queue.dep.add');
  pick.appendChild(ph);
  const candidates = [
    ...schedPending.filter(p => p.id !== job.id).map(p => ({ id: p.id, label: p.label })),
    ...getExportQueue()
      .filter(j => j.id !== job.id && (j.status === 'queued' || j.status === 'rendering'))
      .map(j => ({ id: j.id, label: j.label }))
  ];
  for (const c of candidates) {
    const opt = document.createElement('option');
    opt.value = c.id;
    opt.textContent = c.label;
    pick.appendChild(opt);
  }
  pick.addEventListener('change', () => {
    if (!pick.value) return;
    editQueueJobMeta(job.id, { dependsOn: [...deps, pick.value] });
  });
  ctl.appendChild(pick);
  return ctl;
}

function renderExportQueue(jobs) {
  const list = $('eq-list');
  if (!list) return;
  list.innerHTML = '';
  // S53-B: 'held' joins the active set for the count (the dock's "waiting"
  // readers); held rows carry no progress bar and cancel app-side.
  const active = jobs.filter(j => j.status === 'queued' || j.status === 'rendering' || j.status === 'held');
  for (const job of jobs) {
    const row = document.createElement('div');
    row.className = 'eq-row ' + job.status;
    row.dataset.job = job.id;

    const info = document.createElement('div');
    info.className = 'eq-info';
    const name = document.createElement('span');
    name.className = 'eq-name';
    name.textContent = job.label;
    name.title = job.path;
    const meta = document.createElement('span');
    meta.className = 'eq-meta';
    const s = job.settings || {};
    meta.textContent = s.format
      ? `${s.width}×${s.height} · ${String(s.format).toUpperCase()}`
      : `${s.width}×${s.height}`;
    info.append(name, meta);

    // S53-B: the "waiting on ..." hint - blockedBy() over settled ids.
    if (job.status === 'held') {
      const waiting = queueWaitingIds(job);
      if (waiting.length) {
        const w = document.createElement('span');
        w.className = 'eq-waiting';
        w.textContent = waiting.length === 1
          ? t('queue.waiting', { dep: queueJobLabel(waiting[0]) })
          : t('queue.waiting.multi', { n: waiting.length });
        w.title = t('queue.waiting.title');
        info.appendChild(w);
      }
    }

    const state = document.createElement('span');
    state.className = 'eq-state';
    state.textContent = job.status === 'rendering'
      ? t('queue.rendering', { pct: Math.round(job.pct) })
      : (EQ_STATE_TEXT[job.status] ? t(EQ_STATE_TEXT[job.status]) : job.status);
    if (job.status === 'failed' && job.error) state.title = String(job.error);

    row.append(info, state);

    if (job.status === 'rendering' || job.status === 'queued') {
      const bar = document.createElement('div');
      bar.className = 'eq-bar';
      const fill = document.createElement('div');
      fill.className = 'eq-bar-fill';
      fill.style.width = (job.status === 'rendering' ? job.pct : 0).toFixed(1) + '%';
      bar.appendChild(fill);
      row.appendChild(bar);
    }

    // S53-B: priority + dependency controls on every row.
    row.appendChild(buildQueueRowControls(job));

    const actions = document.createElement('div');
    actions.className = 'eq-actions';
    if (job.status === 'done') {
      const reveal = document.createElement('button');
      reveal.className = 'mini pill';
      reveal.textContent = t('queue.show');
      reveal.setAttribute('aria-label', t('queue.show.aria', { label: job.label }));
      reveal.title = t('queue.show.title');
      reveal.addEventListener('click', async () => {
        if (window.api && window.api.reveal) await window.api.reveal(job.path);
      });
      actions.appendChild(reveal);
    } else if (job.status === 'held') {
      const cancel = document.createElement('button');
      cancel.className = 'mini';
      cancel.textContent = '✕';
      cancel.setAttribute('aria-label', t('queue.cancel.held.aria', { label: job.label }));
      cancel.title = t('queue.cancel.held.title');
      cancel.addEventListener('click', () => cancelHeldJob(job.id));
      actions.appendChild(cancel);
    } else if (job.status === 'queued' || job.status === 'rendering') {
      const cancel = document.createElement('button');
      cancel.className = 'mini';
      cancel.textContent = '✕';
      cancel.setAttribute('aria-label', t('queue.cancel.aria', { label: job.label }));
      cancel.title = t('queue.cancel.title');
      cancel.addEventListener('click', () => cancelExportJob(job.id));
      actions.appendChild(cancel);
    }
    row.appendChild(actions);
    list.appendChild(row);
  }
  const count = $('eq-count');
  if (count) {
    count.textContent = active.length
      ? t('queue.count.active', { n: active.length, m: jobs.length - active.length })
      : (jobs.length === 1 ? t('queue.count.finished.one', { n: jobs.length }) : t('queue.count.finished.many', { n: jobs.length }));
  }
}

// High-frequency progress events update the active row in place (no re-render).
function updateQueueProgressUI(job) {
  if (!job) return;
  const dock = $('export-queue');
  if (!dock || dock.classList.contains('hidden')) return;
  const row = dock.querySelector('.eq-row[data-job="' + job.id + '"]');
  if (!row) return;
  const fill = row.querySelector('.eq-bar-fill');
  const state = row.querySelector('.eq-state');
  if (fill) fill.style.width = job.pct.toFixed(1) + '%';
  if (state && job.status === 'rendering') state.textContent = t('queue.rendering', { pct: Math.round(job.pct) });
  const st = $('status-export');
  if (st && job.status === 'rendering') {
    st.classList.remove('hidden');
    st.textContent = t('queue.statusbar', { label: job.label, pct: Math.round(job.pct) });
  }
}

function handleExportQueueEvent(type, job) {
  if (type === 'progress') { updateQueueProgressUI(job); return; }
  const dock = $('export-queue');
  if (!dock) return;
  // S35 (task-71 item 4): every structural queue event re-arms the debounced
  // ui-prefs persistence, so a crash/kill at ANY point leaves the pending
  // jobs on disk for the next launch (see the queue-survives-restart section).
  scheduleQueuePersist();

  if (type === 'settle' && job) {
    if (job.status === 'done') {
      queueDrainPending.push(job.path);
      // Sprint 61B (task-107): the newest finished export is the loudness
      // measure-source candidate - the readout's measure-contract line names
      // it (measureLoudnessArgs runs against the rendered/exported audio).
      loudLastExportPath = job.path;
      toast(t('queue.done.toast', { label: job.label }), 'good', 4200);
      // Sprint 15B: the GPU encoder failed at runtime and this job was
      // re-rendered on x264 - tell the user so the slower render is explained.
      if (job.fallbackWarning) toast(job.fallbackWarning, 'warn', 6500);
    } else if (job.status === 'failed') {
      toast(t('queue.failed.toast', { label: job.label, error: job.error || t('queue.failed.noerror') }), 'bad', 6500);
    } else if (job.status === 'canceled') {
      toast(t('queue.canceled', { label: job.label }), 'warn');
    }
  }

  // Sprint 53B (task-96): every structural event re-runs the scheduler -
  // a settle frees the serial gate (the pump loop picks the freshly handed
  // head on its next scan), an add/clear re-checks the pool. Runs BEFORE
  // the empty check below so a hand-off can keep the dock open.
  schedPump();

  const jobs = getExportQueue();
  if (!jobs.length && !schedPending.length) {
    // S35: an empty LIVE queue no longer hides the dock while interrupted
    // (restored) jobs are still listed - the dock is the queue's home.
    // S53-B: the scheduler pool counts too (held jobs keep the dock open).
    if (!interruptedJobs.length) {
      dock.classList.add('hidden');
      hideExportStatusBar();
    }
    return;
  }
  showExportDock();
  renderQueueDock();

  const active = jobs.filter(j => j.status === 'queued' || j.status === 'rendering');
  if (!active.length && !schedPending.length) {
    // The queue drained: celebrate what finished (confetti modal, like the
    // classic single-export flow) and bookkeep the session.
    if (queueDrainPending.length) {
      showExportDone(queueDrainPending.slice());
      queueDrainPending = [];
      rememberProject();
      setStatus(t('queue.done'));
    }
    hideExportStatusBar();
  }
}

// ---------- queue survives restart (Sprint 35, task-71 item 4) ----------
// CHOICE (documented): pending export jobs persist in the house ui-prefs file
// (userData/ui-prefs.json, 'exportQueue' key) - NOT in the project file and
// NOT in a store-side list. Reasons: the queue is app-level session state
// (output paths are machine-local - the proxy registry's confinement logic
// says shared .ncproj files must not carry them), and exporter.js (out of
// S35 scope) owns the live queue with no injection API. Jobs that carried a
// per-job project snapshot (the S24B shorts batch) are NOT persisted:
// restoring one without its materialised timeline would render the wrong
// content, and snapshots bloat the prefs file. Restore NEVER auto-resumes:
// interrupted jobs are listed with an explicit per-job Requeue/Discard - the
// task-71 contract. Measured kill-mid-queue path: every structural queue
// event re-arms a 400ms debounced write, so pending jobs are on disk within
// 400ms of being queued; a kill/reopen lists them under #eq-restore.
const QUEUE_PREFS_MAX_BYTES = 256 * 1024;
const QUEUE_RESTORE_MAX = 50;
let interruptedJobs = [];   // restored [{ label, path, settings }] - never auto-run
let queuePersistTimer = null;

// Pending (queued/rendering) jobs that can be restored: settings are required
// (enqueueExports rejects settings-less specs) and snapshot jobs are skipped.
// S51 (task-89 item 7): the restored-but-UNACTED interrupted list rides the
// snapshot too. Before: this wrote the LIVE queue only, so a clean app close
// (the beforeunload persist) with an unacked Interrupted list overwrote the
// prefs file with [] - the jobs were lost on the next launch, contradicting
// both the eq-close note ("a fresh restore still rides the next launch's
// ui-prefs read") and the README's "after a crash or restart" promise.
// Restore shows every file entry as Interrupted (never auto-resumed), so
// merging the unacted list keeps it restorable until Requeue/Discard removes
// it; the dock-close dismissal (interruptedJobs = [] BEFORE the persist) is
// still a real dismiss. A job can never sit in both lists (Requeue splices
// it out before enqueuing), so the merge cannot duplicate. Pre-existing since
// S35 (da1a65b) - found by the S51 restart re-verification, NOT a phase-5
// regression (the restore half re-verified clean post-phase-5).
// S53-B (task-96): the snapshot shape grew two optional fields - priority +
// dependsOn ride every pending entry (pool AND live AND interrupted), so a
// restart restores the v2 queue state. Snapshot-carrying jobs stay excluded
// (the S35 rule above is unchanged).
function persistableQueueJobs() {
  const out = [];
  const metaOf = (j) => ({
    priority: normalizePriority(j.priority),
    dependsOn: Array.isArray(j.dependsOn)
      ? [...new Set(j.dependsOn.filter(d => typeof d === 'string' && d.trim()))]
      : []
  });
  // The scheduler pool first (it is the queue's future), then the live
  // exporter jobs, then the unacted interrupted list (S51 merge rule).
  for (const p of schedPending) {
    if (!p || typeof p.path !== 'string' || !p.path) continue;
    if (!p.settings || typeof p.settings !== 'object') continue;
    if (p.project) continue; // snapshot jobs are not restorable (documented above)
    out.push({ label: p.label, path: p.path, settings: p.settings, ...metaOf(p) });
  }
  for (const j of getExportQueue()) {
    if (!j || (j.status !== 'queued' && j.status !== 'rendering')) continue;
    if (j.project) continue; // snapshot jobs are not restorable (documented above)
    if (!j.settings || typeof j.settings !== 'object') continue;
    out.push({ label: j.label, path: j.path, settings: j.settings, ...metaOf(j) });
  }
  for (const j of interruptedJobs) {
    if (!j || typeof j.path !== 'string' || !j.path) continue;
    if (!j.settings || typeof j.settings !== 'object') continue;
    out.push({ label: j.label, path: j.path, settings: j.settings, ...metaOf(j) });
  }
  return out;
}

async function persistQueueSnapshot() {
  try {
    const jobs = persistableQueueJobs();
    // over budget: keep the head (the oldest pending jobs), drop the tail
    while (jobs.length > 1 && JSON.stringify(jobs).length > QUEUE_PREFS_MAX_BYTES) jobs.pop();
    await writeUiPrefs({ exportQueue: jobs });
  } catch (e) { /* queue persistence must never break the app */ }
}

function scheduleQueuePersist() {
  if (queuePersistTimer) clearTimeout(queuePersistTimer);
  queuePersistTimer = setTimeout(() => { queuePersistTimer = null; persistQueueSnapshot(); }, 400);
}

// Validate a persisted list (a hand-edited prefs file is junk-tolerant input,
// the smartAlbums precedent): only well-formed {path, settings} entries ride.
//
// S53-B MIGRATION (documented): the snapshot shape grew `priority` +
// `dependsOn`. OLD snapshots (S35..S52) carry NEITHER field - they load with
// the engine defaults: normalizePriority(undefined) -> 'normal' and a
// missing/junk dependsOn -> []. A pre-v2 file therefore restores byte-for-
// byte like it did before S53-B (every job normal priority, no deps), and a
// hand-edited junk priority/dependsOn degrades exactly the way the engine
// degrades them. NOTE (engine MISSING-DEP POLICY): the snapshot carries no
// job ids, so a restored dependsOn edge can only point at an id that the
// requeue re-created - edges whose target was never requeued (or was
// requeued under a new id) are dropped by resolveDependencies with a
// warning instead of deadlocking the dock.
function normalizePersistedQueue(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const j of list) {
    if (!j || typeof j !== 'object' || Array.isArray(j)) continue;
    if (typeof j.path !== 'string' || !j.path) continue;
    if (!j.settings || typeof j.settings !== 'object' || Array.isArray(j.settings)) continue;
    out.push({
      label: typeof j.label === 'string' && j.label ? j.label : j.path,
      path: j.path,
      settings: j.settings,
      priority: normalizePriority(j.priority), // migration: missing/junk -> 'normal'
      dependsOn: Array.isArray(j.dependsOn)   // migration: missing/junk -> []
        ? [...new Set(j.dependsOn.filter(d => typeof d === 'string' && d.trim()))]
        : []
    });
    if (out.length >= QUEUE_RESTORE_MAX) break;
  }
  return out;
}

async function restoreQueueFromPrefs() {
  try {
    const prefs = await readUiPrefs();
    interruptedJobs = normalizePersistedQueue(prefs.exportQueue);
  } catch (e) { interruptedJobs = []; }
  renderInterruptedQueue();
}

function renderInterruptedQueue() {
  const host = $('eq-restore');
  if (!host) return;
  host.textContent = '';
  if (!interruptedJobs.length) {
    host.classList.add('hidden');
    return;
  }
  host.classList.remove('hidden');
  const head = document.createElement('div');
  head.className = 'eq-restore-head';
  head.textContent = t('queue.restore.head', { n: interruptedJobs.length });
  host.appendChild(head);
  interruptedJobs.forEach((job, idx) => {
    const row = document.createElement('div');
    row.className = 'eq-row interrupted';
    const info = document.createElement('div');
    info.className = 'eq-info';
    const name = document.createElement('span');
    name.className = 'eq-name';
    name.textContent = job.label;
    name.title = job.path;
    const meta = document.createElement('span');
    meta.className = 'eq-meta';
    const s = job.settings || {};
    meta.textContent = s.width ? `${s.width}×${s.height}${s.format ? ' · ' + String(s.format).toUpperCase() : ''}` : '';
    // Sprint 53B (task-96): the restored job's v2 meta rides the snapshot -
    // a non-normal priority gets a note, a dependency count gets one too
    // (the edge itself is re-checked by the engine on requeue: a dep whose
    // target was never requeued is dropped with the MISSING-DEP warning).
    const metaBits = [];
    if (normalizePriority(job.priority) !== 'normal') metaBits.push(t(PRIO_TEXT[normalizePriority(job.priority)]));
    if (Array.isArray(job.dependsOn) && job.dependsOn.length) metaBits.push(t('queue.dep.restore.count', { n: job.dependsOn.length }));
    if (metaBits.length) meta.textContent = (meta.textContent ? meta.textContent + ' · ' : '') + metaBits.join(' · ');
    info.append(name, meta);
    const state = document.createElement('span');
    state.className = 'eq-state';
    state.textContent = t('queue.state.interrupted');
    const actions = document.createElement('div');
    actions.className = 'eq-actions';
    // Requeue is the ONLY path back into the live queue (user action, never
    // automatic). Handlers are rebound on every re-render, so the captured
    // idx is always current.
    const requeue = document.createElement('button');
    requeue.className = 'mini pill';
    requeue.textContent = t('queue.restore.requeue');
    requeue.setAttribute('aria-label', t('queue.restore.requeue.aria', { label: job.label }));
    requeue.title = t('queue.restore.requeue.title');
    requeue.addEventListener('click', () => {
      interruptedJobs.splice(idx, 1);
      // Sprint 53B (task-96): Requeue rides the v2 funnel, so the restored
      // priority + dependsOn meta re-enter the scheduler like any fresh job.
      enqueueQueueJobs([{
        label: job.label, path: job.path, settings: job.settings,
        priority: job.priority, dependsOn: job.dependsOn
      }]);
      void persistQueueSnapshot();
      renderInterruptedQueue();
      toast(t('queue.restore.requeued', { label: job.label }), 'info', 4200);
    });
    const discard = document.createElement('button');
    discard.className = 'mini';
    discard.textContent = t('queue.restore.discard');
    discard.setAttribute('aria-label', t('queue.restore.discard.aria', { label: job.label }));
    discard.title = t('queue.restore.discard.title');
    discard.addEventListener('click', () => {
      interruptedJobs.splice(idx, 1);
      void persistQueueSnapshot();
      renderInterruptedQueue();
    });
    actions.append(requeue, discard);
    row.append(info, state, actions);
    host.appendChild(row);
  });
}

function showExportDone(paths) {
  const list = $('exp-done-list');
  if (list) {
    list.innerHTML = '';
    for (const p of paths) {
      const row = document.createElement('div');
      row.textContent = p;
      list.appendChild(row);
    }
  }
  const text = $('exp-done-text');
  if (text) text.textContent = paths.length > 1 ? t('done.text.many', { n: paths.length }) : t('done.text');
  $('export-done').dataset.path = paths[0] || '';
  $('export-done').classList.remove('hidden');
  confetti($('export-done'));
  toast(t('done.title'), 'good', 4000);
}

function prefersReducedMotion() {
  try {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  } catch (e) { return false; }
}

function confetti(host) {
  // a11y: users who asked for reduced motion get the celebration without the
  // falling-paper animation (CSS hides .confetti too; cards.js canvas confetti
  // is static artwork and stays).
  if (!host || prefersReducedMotion()) return;
  for (let i = 0; i < 26; i++) {
    const s = document.createElement('i');
    s.className = 'confetti';
    s.style.left = (10 + Math.random() * 80) + '%';
    s.style.background = ['#FF8FC7', '#CDB4FF', '#9FE8D2', '#FFE9A8', '#A9D4FF'][i % 5];
    s.style.animationDelay = (Math.random() * 0.5).toFixed(2) + 's';
    s.style.animationDuration = (1.6 + Math.random() * 1.2).toFixed(2) + 's';
    s.style.transform = `rotate(${Math.random() * 360}deg)`;
    host.appendChild(s);
    setTimeout(() => s.remove(), 3200);
  }
}

function wireExport() {
  $('exp-format').addEventListener('change', syncExportFormatUI);
  $('exp-resolution').addEventListener('change', () => {
    $('exp-custom-row').classList.toggle('hidden', $('exp-resolution').value !== 'custom');
    updateExportSummary();
  });
  $('exp-fps').addEventListener('change', updateExportSummary);
  $('exp-quality').addEventListener('change', updateExportSummary);
  // Sprint 15B: encoder change refilters the preset ladder + parity note.
  $('exp-encoder').addEventListener('change', () => {
    refreshEncoderPresetUI();
    updateEncoderNote();
    updateExportSummary();
  });
  $('exp-preset').addEventListener('change', updateExportSummary);
  $('exp-loudnorm').addEventListener('change', updateExportSummary);
  $('exp-ducking').addEventListener('change', updateExportSummary);
  $('exp-fit').addEventListener('change', updateExportSummary);
  $('exp-batch').addEventListener('change', () => {
    if ($('exp-batch').checked) renderExportTargets();
    updateExportSummary();
  });
  $('exp-choose').addEventListener('click', async () => {
    const p = await window.api.exportDialog('output.' + exportExt());
    if (p) {
      $('exp-output').textContent = p;
      $('exp-output').dataset.path = p;
    }
  });
  $('exp-cancel').addEventListener('click', closeExportModal);
  $('exp-close').addEventListener('click', closeExportModal);
  $('exp-go').addEventListener('click', startExport);
  $('exp-done-close').addEventListener('click', () => $('export-done').classList.add('hidden'));
  $('exp-done-reveal').addEventListener('click', async () => {
    const p = $('export-done').dataset.path;
    if (p && window.api.reveal) await window.api.reveal(p);
  });
  // background export queue dock
  $('eq-cancel-all').addEventListener('click', () => {
    cancelAllExports();
    // Sprint 53B (task-96): "cancel all" empties the WHOLE queue - the
    // scheduler pool (held jobs never reached the exporter) goes too, and a
    // cycle refusal is moot once nothing is queued.
    schedPending = [];
    clearQueueCycleError();
    renderQueueDock();
    void persistQueueSnapshot();
  });
  $('eq-close').addEventListener('click', () => {
    clearFinishedExports();
    // S35 (task-71 item 4): closing the dock also dismisses the restored
    // (interrupted) list - the user has seen it. S51 correction: the dismiss
    // is now REALLY a dismiss - the persist right after runs with the cleared
    // list, so the dismissed jobs leave the file for good (the pre-S51 note
    // here claimed a fresh restore would ride the next launch, but the
    // beforeunload/dock-close persist was dropping the unacted list instead).
    // An UNACTED list survives a clean app close (persistableQueueJobs
    // merges interruptedJobs - S51 task-89 item 7).
    // Sprint 53B (task-96): closing the dock dismisses the scheduler pool
    // too - a held job never started rendering, and close is the user's
    // "I have seen the queue" action (S51 dismiss semantics). Jobs already
    // queued/rendering in the exporter keep running as before. The clears
    // all precede the persist (the S51 dismiss ordering stands).
    schedPending = [];
    clearQueueCycleError();
    renderQueueDock();
    interruptedJobs = [];
    void persistQueueSnapshot();
    renderInterruptedQueue();
    const dock = $('export-queue');
    if (dock && !getExportQueue().length && !interruptedJobs.length) dock.classList.add('hidden');
  });
  onExportQueueChange(handleExportQueueEvent);
  // Sprint 61B (task-107): the loudness target picker rides the export
  // funnel (chips + custom LUFS/TP inputs + master/measure buttons).
  wireLoudTarget();
}

// ---------- save frame / thumbnail ----------
async function saveFrame() {
  if (timelineDuration() <= 0) { toast(t('frame.empty'), 'warn'); return; }
  const name = (state.project.name || 'thumbnail').replace(/[\\/:*?"<>|]+/g, '-') + '-thumb.png';
  const p = await window.api.saveFrameDialog(name);
  if (!p) return;
  const type = /\.jpe?g$/i.test(p) ? 'image/jpeg' : 'image/png';
  // frameDataUrl renders the live canvas, so guides would be baked into the
  // saved file — hide them for the synchronous render, then restore.
  const prevSafe = state.safeZones;
  let data;
  try {
    state.safeZones = false;
    data = preview.frameDataUrl(type, 0.92);
  } finally {
    state.safeZones = prevSafe;
  }
  if (!data) { toast(t('frame.renderfail'), 'bad'); return; }
  try {
    await window.api.writeFrame(p, data);
    toast(t('frame.saved.toast', { path: p }), 'good', 4200);
    setStatus(t('frame.saved.status'));
  } catch (e) {
    toast(t('frame.savefail', { message: e.message }), 'bad');
  }
}

// ---------- auto montage ----------
let montageSelection = new Set();

function openMontage() {
  const media = state.project.media.filter(m => m.kind !== 'audio');
  if (!media.length) { toast(t('montage.needmedia'), 'warn'); return; }
  montageSelection = new Set(media.map(m => m.id));
  renderMontageList();
  const music = state.project.media.filter(m => m.kind === 'audio');
  const sel = $('mg-music');
  sel.innerHTML = '';
  const none = document.createElement('option');
  none.value = '';
  none.textContent = t('montage.music.none');
  sel.appendChild(none);
  for (const m of music) {
    const o = document.createElement('option');
    o.value = m.id;
    o.textContent = m.name;
    sel.appendChild(o);
  }
  const first = music.find(m => m.id === state.beatSource) || music[0];
  if (first) sel.value = first.id;
  const hasBeats = !!getBeatTimes().length;
  $('mg-beat').disabled = !hasBeats;
  $('mg-beat').checked = hasBeats;
  $('mg-add-music').checked = !!first;
  updateMontageSummary();
  $('montage-modal').classList.remove('hidden');
}

function getBeatTimes() {
  if (state.beats && Array.isArray(state.beats.beats) && state.beats.beats.length) return state.beats.beats;
  if (state.project.beats && Array.isArray(state.project.beats.times)) return state.project.beats.times;
  return [];
}

function renderMontageList() {
  const host = $('mg-list');
  if (!host) return;
  host.innerHTML = '';
  const media = state.project.media.filter(m => m.kind !== 'audio');
  for (const m of media) {
    const row = document.createElement('label');
    row.className = 'mg-item';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = montageSelection.has(m.id);
    cb.addEventListener('change', () => {
      if (cb.checked) montageSelection.add(m.id);
      else montageSelection.delete(m.id);
      updateMontageSummary();
    });
    if (m.thumbUrl) {
      const img = document.createElement('img');
      img.src = withToken(m.thumbUrl);
      img.alt = '';
      row.appendChild(img);
    }
    const name = document.createElement('span');
    name.textContent = m.name;
    const kind = document.createElement('span');
    kind.className = 'mg-kind';
    kind.textContent = m.kind === 'image' ? t('montage.kind.photo') : fmtDur(m.duration);
    row.append(cb, name, kind);
    host.appendChild(row);
  }
}

function montageItems() {
  return state.project.media
    .filter(m => montageSelection.has(m.id) && m.kind !== 'audio')
    .map(m => ({ mediaId: m.id, kind: m.kind, duration: m.duration, name: m.name }));
}

function updateMontageSummary() {
  const items = montageItems();
  const shot = parseFloat($('mg-shot').value) || 2;
  const el = $('mg-shot-val');
  if (el) el.textContent = shot.toFixed(1) + 's';
  const beats = getBeatTimes();
  const musicId = $('mg-music').value;
  const music = musicId ? getMedia(musicId) : null;
  const useBeats = $('mg-beat').checked && beats.length > 1;
  const musicDur = music ? music.duration : 0;
  const plan = planMontage({
    items,
    shotSeconds: shot,
    beats: useBeats ? beats : [],
    beatSync: useBeats,
    transition: $('mg-transition').value,
    transitionDuration: parseFloat($('mg-trans-dur').value) || 0.35,
    duration: musicDur > 0 ? musicDur : null
  });
  const summary = $('mg-summary');
  if (!summary) return;
  // build with DOM nodes: music.name is file content, never markup
  summary.textContent = '';
  if (!items.length) {
    summary.textContent = t('montage.summary.empty');
    return;
  }
  const appendBit = (node) => {
    if (summary.childNodes.length) summary.appendChild(document.createTextNode(' · '));
    summary.appendChild(node);
  };
  const boldBit = (text) => {
    const b = document.createElement('b');
    b.textContent = text;
    return b;
  };
  appendBit(boldBit(plan.shots === 1 ? t('montage.summary.shots.one', { n: plan.shots }) : t('montage.summary.shots.many', { n: plan.shots })));
  appendBit(boldBit(t('montage.summary.length', { dur: fmtDur(plan.total) })));
  if (useBeats) appendBit(document.createTextNode(t('montage.summary.beatsync')));
  if (music) appendBit(document.createTextNode(t('montage.summary.music', { name: music.name })));
}

function wireMontage() {
  $('mg-close').addEventListener('click', () => $('montage-modal').classList.add('hidden'));
  $('mg-cancel').addEventListener('click', () => $('montage-modal').classList.add('hidden'));
  $('mg-all').addEventListener('click', () => { montageSelection = new Set(state.project.media.filter(m => m.kind !== 'audio').map(m => m.id)); renderMontageList(); updateMontageSummary(); });
  $('mg-none').addEventListener('click', () => { montageSelection = new Set(); renderMontageList(); updateMontageSummary(); });
  $('mg-invert').addEventListener('click', () => {
    const all = state.project.media.filter(m => m.kind !== 'audio').map(m => m.id);
    montageSelection = new Set(all.filter(id => !montageSelection.has(id)));
    renderMontageList();
    updateMontageSummary();
  });
  $('mg-shot').addEventListener('input', updateMontageSummary);
  $('mg-transition').addEventListener('change', updateMontageSummary);
  $('mg-trans-dur').addEventListener('change', updateMontageSummary);
  $('mg-beat').addEventListener('change', updateMontageSummary);
  $('mg-music').addEventListener('change', updateMontageSummary);
  $('mg-add-music').addEventListener('change', updateMontageSummary);
  $('mg-go').addEventListener('click', buildMontage);
}

function buildMontage() {
  const items = montageItems();
  if (!items.length) { toast(t('montage.needclip'), 'warn'); return; }
  const beats = getBeatTimes();
  const useBeats = $('mg-beat').checked && beats.length > 1;
  const musicId = $('mg-music').value;
  const music = musicId ? getMedia(musicId) : null;
  const shot = parseFloat($('mg-shot').value) || 2;
  const musicDur = music ? music.duration : 0;
  const plan = planMontage({
    items,
    shotSeconds: shot,
    beats: useBeats ? beats : [],
    beatSync: useBeats,
    transition: $('mg-transition').value,
    transitionDuration: parseFloat($('mg-trans-dur').value) || 0.35,
    duration: musicDur > 0 ? musicDur : null
  });
  if (!plan.clips.length) { toast(t('montage.planfail'), 'warn'); return; }

  const track = addTrack('video');
  track.name = 'Promo montage';
  emit('change');
  const created = applyMontage(track.id, plan);
  if (!created) { toast(t('montage.addfail'), 'bad'); return; }

  // drop the music bed underneath if requested
  if (music && $('mg-add-music').checked) {
    let audioTrack = state.project.tracks.find(t => t.kind === 'audio' && (t.role || 'music') === 'music' && !t.locked);
    if (!audioTrack) { audioTrack = addTrack('audio'); }
    const existing = audioTrack.clips.find(c => c.mediaId === music.id && c.start < 0.05);
    if (!existing) {
      const clip = addClipToTrack(audioTrack.id, music.id, 0);
      if (clip) {
        clip.duration = Math.min(music.duration, Math.max(plan.total, shot));
        reconcileTrack(audioTrack);
        emit('change');
      }
    }
    if (!state.project.mix.ducking && state.project.tracks.some(t => t.kind === 'audio' && t.role === 'voice')) {
      setMix({ ducking: true });
    }
  }
  $('montage-modal').classList.add('hidden');
  zoomFit();
  refreshPreviewEmpty();
  toast(t('montage.done', { shots: plan.shots, dur: fmtDur(plan.total) }), 'good', 4200);
  setStatus(t('montage.status'));
}

// ---------- Sprint 38B (task-77): beat-synced cutting GUI ----------
// The GUI surface on top of the S38-A engine (beat.js beatGrid +
// snapTimesToBeats, montage.js montageToBeats). Phase-5 research signal N24
// (Canva Beat Sync / vidio.ai): productized beat-synced cutting for
// montages and social energy. Three surfaces:
//
//   1. BEAT-GRID LANE on music clips: every audio clip on the timeline is
//      decoded through the S33-B getWordAudio PCM path (/__media/ fetch ->
//      decodeAudioData -> mono mixdown, wordAudioCache, cleared on project
//      change) and analysed with beat.js beatGrid; the result is cached per
//      mediaId in state.beatGrids (session-only, the state.autoCut.byMedia
//      precedent, cleared by clearBeatGrids on project change) and
//      timeline.js drawClip paints the ticks + bpm/confidence chip from it.
//      Fire-and-forget like the S37-B lazy PCM pass: a decode that fails is
//      never retried (bsTried, the fmPcmTried precedent) and the first paint
//      simply has no lane yet.
//   2. 🥁 SNAP CUTS TO BEATS (timeline toolbar): snapClipBoundaries (the
//      pure beat.js helper over snapTimesToBeats) turns the selected clips'
//      cut points (their starts) into a PREVIEW list (time, deltaSec,
//      snapped/kept) in a confirm dialog; applying moves the clips through
//      the store's setClipProp 'start' - the clip-move API the timeline drag
//      and the Properties Start field ride - with commit=false (it clamps +
//      reconciles per clip, emits only on commit), wrapped in ONE
//      pushHistory + one emit('change'): the house bulk pattern (the
//      relinkMediaBatch precedent).
//   3. ⚡ AUTO-MONTAGE TO BEAT (Studio · Beat sync): pick a music track +
//      clip pool -> montageToBeats plan -> live preview (shot count,
//      duration, beat coverage via the pure beat.js beatCoverage helper,
//      planner warnings) -> materialize through the S7 applier:
//      addTrack('video') + applyMontage(track.id, plan) - ONE history step
//      inside the applier, exactly like buildMontage - plus the optional
//      music bed underneath (same code path as buildMontage).
//
// GRID SOURCE DECISION (documented): the snap action snaps onto the
// TIMELINE-time beats collected from the lane cache (bsCollectTimelineBeats:
// every audio clip's source beats mapped through the clip, merged + sorted +
// ms-deduped) - the grid you see on the lane is the grid you snap to. The
// auto-montage uses the SELECTED music track's SOURCE-time grid:
// montageToBeats lays the plan out from startAt=0 and the music bed is
// placed at 0, so source beats are timeline beats there.
//
// mediaId -> { beats, bpm, confidence, warnings } (beatGrid output).
// Session-only; cleared on project change (clearBeatGrids). Timeline.js
// drawClip reads it with a guard, so an unpainted first frame is safe.
if (!state.beatGrids) state.beatGrids = {};
const bsTried = new Set(); // media ids whose decode was already attempted (never retried)
let bsScanTimer = null;    // debounce handle for the lazy lane scan
let bsSnapRows = null;     // last snap preview {rows, beatCount} (dev hook)
let bsMontagePlan = null;  // last auto-montage plan (dev hook)
let bsMontageSelection = new Set(); // clip-pool media ids (montage dialog)
let bsMontageMusicId = '';          // selected music media id (montage dialog)

function clearBeatGrids() {
  state.beatGrids = {};
  bsTried.clear();
}

// Decode + analyse ONE media through the S33-B path, fire-and-forget safe.
// Resolves when the grid is cached (or the attempt failed / was already
// tried). A failed decode warns once per media and is never retried; the
// open montage dialog (if any) re-renders when a grid lands.
async function bsEnsureGrid(mediaId) {
  if (!mediaId || state.beatGrids[mediaId] || bsTried.has(mediaId)) return;
  const media = getMedia(mediaId);
  if (!media) return;
  try {
    const rec = await getWordAudio(media); // cached per mediaId; throws on fetch/decode failure
    if (rec) {
      state.beatGrids[mediaId] = beatGrid(rec.samples, rec.sampleRate);
      emit('change'); // the lane + chips appear on repaint
      if ($('bs-montage-modal') && !$('bs-montage-modal').classList.contains('hidden')) {
        updateBeatMontagePreview(); // the open dialog's preview fills in
      }
    }
  } catch (e) {
    bsTried.add(mediaId); // a failed decode is never retried (fmPcmTried precedent)
    toast(t('bs.lane.decodefail', { name: media.name }), 'warn', 4600);
  }
}

// Lazy lane scan: every audio clip media on the timeline without a grid yet
// gets one, once per media per session. Debounced + fire-and-forget (the
// S37-B fmLoadPcmFor precedent: the first paint renders without the lane,
// the scan lands and the repaint shows it).
function bsScheduleLaneScan() {
  if (bsScanTimer) return;
  bsScanTimer = setTimeout(() => {
    bsScanTimer = null;
    void bsScanBeatLanes();
  }, 300);
}

async function bsScanBeatLanes() {
  const seen = new Set();
  for (const track of state.project.tracks || []) {
    for (const clip of track.clips || []) {
      const media = getMedia(clip.mediaId);
      if (!media || media.kind !== 'audio' || seen.has(media.id)) continue;
      seen.add(media.id);
      if (state.beatGrids[media.id] || bsTried.has(media.id)) continue;
      await bsEnsureGrid(media.id); // sequential: decodes are heavy, keep it gentle
    }
  }
}

// Timeline-time beat list from the lane cache (the documented grid source
// for the snap action): every audio clip contributes its media's source
// beats mapped through the clip (start + (src - inPoint) / speed), merged,
// sorted and ms-deduped.
function bsCollectTimelineBeats() {
  const out = [];
  const seen = new Set();
  for (const track of state.project.tracks || []) {
    for (const clip of track.clips || []) {
      const media = getMedia(clip.mediaId);
      if (!media || media.kind !== 'audio') continue;
      const grid = state.beatGrids[media.id];
      if (!grid || !Array.isArray(grid.beats) || !grid.beats.length) continue;
      const sp = Number(clip.speed);
      const speed = Number.isFinite(sp) && sp > 0 ? sp : 1;
      const inPoint = Number.isFinite(Number(clip.inPoint)) ? Number(clip.inPoint) : 0;
      const start = Number(clip.start);
      if (!Number.isFinite(start)) continue;
      for (const b of grid.beats) {
        const t = start + (Number(b) - inPoint) / speed;
        if (!Number.isFinite(t)) continue;
        const key = Math.round(t * 1000);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(Math.round(t * 1000) / 1000);
      }
    }
  }
  out.sort((a, b) => a - b);
  return out;
}

// ---------- 🥁 Snap cuts to beats ----------
// mm:ss.ss for the preview rows (seconds with hundredths; the delta column
// carries the sign, so no hours prefix gymnastics - fmTC stays for the
// timecode surfaces).
function bsTC(sec) {
  let s = Number(sec);
  if (!Number.isFinite(s) || s < 0) s = 0;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rest = (s % 60).toFixed(2);
  return (h > 0 ? h + ':' : '') + String(m).padStart(2, '0') + ':' + rest.padStart(5, '0');
}

function openSnapPreview() {
  const beats = bsCollectTimelineBeats();
  if (beats.length < 2) { toast(t('bs.snap.nogrid'), 'warn', 4200); return; }
  // the selection when there is one, otherwise every clip on the timeline
  // (the task's range fallback - the preview lists everything, so nothing
  // is applied without the confirm)
  const sel = state.selection;
  const clips = [];
  for (const track of state.project.tracks || []) {
    if (track.locked) continue;
    for (const clip of track.clips || []) {
      if (sel && sel.size && !sel.has(clip.id)) continue;
      clips.push(clip);
    }
  }
  if (!clips.length) { toast(t('bs.snap.noclip'), 'warn'); return; }
  const rows = snapClipBoundaries(clips, { beats }); // pure helper (beat.js)
  bsSnapRows = { rows, beatCount: beats.length };
  renderSnapPreview(rows);
  $('bs-snap-modal').classList.remove('hidden');
}

// Preview rows: DOM nodes + textContent only (project names never become
// markup - the house rule). One row per clip boundary, in start order.
function renderSnapPreview(rows) {
  const host = $('bs-snap-list');
  const summary = $('bs-snap-summary');
  if (!host) return;
  host.innerHTML = '';
  const moving = rows.filter(r => r.snapped);
  for (const r of rows) {
    const row = document.createElement('div');
    row.className = 'bs-snap-row';
    row.setAttribute('role', 'listitem');
    const tc = document.createElement('span');
    tc.className = 'bs-snap-tc';
    tc.textContent = bsTC(r.time);
    const delta = document.createElement('span');
    delta.className = 'bs-snap-delta';
    delta.textContent = r.snapped
      ? (r.deltaSec > 0 ? '+' : '') + r.deltaSec.toFixed(3) + 's'
      : '—';
    const badge = document.createElement('span');
    badge.className = 'bs-badge ' + (r.snapped ? 'snapped' : 'kept');
    badge.textContent = t(r.snapped ? 'bs.snap.badge.snapped' : 'bs.snap.badge.kept');
    row.append(tc, delta, badge);
    host.appendChild(row);
  }
  if (summary) {
    summary.textContent = '';
    summary.appendChild(document.createTextNode(
      t('bs.snap.summary', { n: moving.length, total: rows.length })));
  }
}

// Apply the previewed snaps: ONE history step for the whole batch (the
// house bulk pattern - the relinkMediaBatch precedent). pushHistory once,
// then setClipProp 'start' (the clip-move API the timeline drag + the
// Properties Start field ride) with commit=false - it clamps + reconciles
// per clip - and ONE emit('change') at the end.
function applySnapPreview() {
  $('bs-snap-modal').classList.add('hidden');
  const rows = bsSnapRows ? bsSnapRows.rows.filter(r => r.snapped) : [];
  bsSnapRows = null;
  if (!rows.length) { toast(t('bs.snap.nothing'), 'info'); return; }
  const movable = rows.filter(r => {
    const track = findClipTrack(r.clipId);
    return track && !track.locked;
  });
  if (!movable.length) { toast(t('bs.snap.noclip'), 'warn'); return; }
  pushHistory();
  let moved = 0;
  for (const r of movable) {
    if (setClipProp(r.clipId, 'start', r.newTime, false)) moved++;
  }
  emit('change');
  if (!moved) { toast(t('bs.snap.noclip'), 'warn'); return; }
  toast(t('bs.snap.done', { n: moved }), 'good', 3200);
  setStatus(t('bs.snap.status'));
}

// ---------- ⚡ Auto-montage to beat ----------
function openBeatMontage() {
  const music = (state.project.media || []).filter(m => m.kind === 'audio');
  const pool = (state.project.media || []).filter(m => m.kind !== 'audio');
  if (!music.length) { toast(t('bs.montage.needmusic'), 'warn'); return; }
  if (!pool.length) { toast(t('montage.needclip'), 'warn'); return; }
  bsMontageSelection = new Set(pool.map(m => m.id));
  const first = music.find(m => m.id === state.beatSource) || music[0];
  bsMontageMusicId = first ? first.id : '';
  renderBeatMontageLists();
  updateBeatMontagePreview();
  $('bs-montage-modal').classList.remove('hidden');
  // the selected music may not be on the timeline yet - make sure its grid
  // lands so the preview fills in (fire-and-forget; bsEnsureGrid re-renders
  // the open dialog when the grid arrives)
  void bsEnsureGrid(bsMontageMusicId);
}

// Music select + clip-pool checkbox list (the S7 renderMontageList pattern:
// thumbnails via withToken, names via textContent, kind/duration tail).
function renderBeatMontageLists() {
  const sel = $('bs-music');
  if (sel) {
    sel.innerHTML = '';
    for (const m of (state.project.media || []).filter(x => x.kind === 'audio')) {
      const o = document.createElement('option');
      o.value = m.id;
      o.textContent = m.name;
      sel.appendChild(o);
    }
    sel.value = bsMontageMusicId;
  }
  const host = $('bs-clip-list');
  if (!host) return;
  host.innerHTML = '';
  for (const m of (state.project.media || []).filter(x => x.kind !== 'audio')) {
    const row = document.createElement('label');
    row.className = 'mg-item';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = bsMontageSelection.has(m.id);
    cb.addEventListener('change', () => {
      if (cb.checked) bsMontageSelection.add(m.id);
      else bsMontageSelection.delete(m.id);
      updateBeatMontagePreview();
    });
    if (m.thumbUrl) {
      const img = document.createElement('img');
      img.src = withToken(m.thumbUrl);
      img.alt = '';
      row.appendChild(img);
    }
    const name = document.createElement('span');
    name.textContent = m.name;
    const kind = document.createElement('span');
    kind.className = 'mg-kind';
    kind.textContent = m.kind === 'image' ? t('montage.kind.photo') : fmtDur(m.duration);
    row.append(cb, name, kind);
    host.appendChild(row);
  }
}

function bsMontageGrid() {
  const g = state.beatGrids[bsMontageMusicId];
  return g && Array.isArray(g.beats) ? g : null;
}

// The live plan from the current dialog state, or null when the inputs
// cannot produce one (no pool, no grid, < 2 beats).
function bsMontagePlanNow() {
  const grid = bsMontageGrid();
  if (!grid || grid.beats.length < 2) return null;
  const ids = Array.from(bsMontageSelection);
  if (!ids.length) return null;
  const shot = parseFloat($('bs-shot').value) || 2;
  return montageToBeats({
    beatTimes: grid.beats,
    clipCount: ids.length,
    clipDurationSec: shot,
    opts: { mediaIds: ids, transition: 'fade', transitionDuration: 0.35 }
  });
}

// Live preview: shot count · duration · beat coverage · bpm hint · planner
// warnings. DOM nodes + textContent only; the engine's warning strings ride
// verbatim behind a ⚠ prefix (they carry numbers, never markup).
function updateBeatMontagePreview() {
  const summary = $('bs-summary');
  const shotVal = $('bs-shot-val');
  if (shotVal) shotVal.textContent = (parseFloat($('bs-shot').value) || 2).toFixed(1) + 's';
  if (!summary) return;
  summary.textContent = '';
  const appendBit = (node) => {
    if (summary.childNodes.length) summary.appendChild(document.createTextNode(' · '));
    summary.appendChild(node);
  };
  const boldBit = (text) => {
    const b = document.createElement('b');
    b.textContent = text;
    return b;
  };
  if (!bsMontageSelection.size) {
    summary.textContent = t('montage.needclip');
    return;
  }
  const grid = bsMontageGrid();
  if (!grid) {
    summary.textContent = t('bs.montage.analysing');
    return;
  }
  if (grid.beats.length < 2) {
    summary.textContent = t('bs.montage.nobeats');
    return;
  }
  const plan = bsMontagePlanNow();
  if (!plan || !plan.clips.length) {
    summary.textContent = t('montage.planfail');
    return;
  }
  const cov = beatCoverage(plan, grid.beats); // pure helper (beat.js)
  appendBit(boldBit(plan.shots === 1
    ? t('montage.summary.shots.one', { n: plan.shots })
    : t('montage.summary.shots.many', { n: plan.shots })));
  appendBit(boldBit(t('montage.summary.length', { dur: fmtDur(plan.total) })));
  appendBit(document.createTextNode(t('bs.montage.coverage', {
    on: cov.onBeat, total: cov.cuts, pct: Math.round(cov.coverage * 100)
  })));
  if (grid.bpm > 0) {
    appendBit(document.createTextNode(t('bs.montage.bpmhint', {
      bpm: grid.bpm, shot: shotLengthForBpm(grid.bpm, 2)
    })));
  }
  for (const w of plan.warnings || []) {
    const line = document.createElement('div');
    line.className = 'bs-montage-note';
    line.textContent = '⚠ ' + w;
    summary.appendChild(line);
  }
}

// Materialize: the S7 applier path (buildMontage's shape) - a fresh video
// track + applyMontage (ONE history step inside the applier; the plan clips
// are exactly the {mediaId, start, inPoint, duration, transition} objects
// it consumes), then the optional music bed underneath, unchanged from
// buildMontage.
function buildBeatMontage() {
  const plan = bsMontagePlanNow();
  if (!plan || !plan.clips.length) { toast(t('montage.planfail'), 'warn'); return; }
  bsMontagePlan = plan; // dev hook
  const track = addTrack('video');
  track.name = 'Beat montage';
  emit('change');
  const created = applyMontage(track.id, plan);
  if (!created) { toast(t('montage.addfail'), 'bad'); return; }
  const music = getMedia(bsMontageMusicId);
  if (music && $('bs-addmusic') && $('bs-addmusic').checked) {
    let audioTrack = state.project.tracks.find(tr => tr.kind === 'audio' && (tr.role || 'music') === 'music' && !tr.locked);
    if (!audioTrack) audioTrack = addTrack('audio');
    const existing = audioTrack.clips.find(c => c.mediaId === music.id && c.start < 0.05);
    if (!existing) {
      const clip = addClipToTrack(audioTrack.id, music.id, 0);
      if (clip) {
        clip.duration = Math.min(music.duration, Math.max(plan.total, 2));
        reconcileTrack(audioTrack);
        emit('change');
      }
    }
    if (!state.project.mix.ducking && state.project.tracks.some(tr => tr.kind === 'audio' && tr.role === 'voice')) {
      setMix({ ducking: true });
    }
  }
  $('bs-montage-modal').classList.add('hidden');
  zoomFit();
  refreshPreviewEmpty();
  toast(t('bs.montage.done', { shots: plan.shots, dur: fmtDur(plan.total) }), 'good', 4200);
  setStatus(t('bs.montage.status'));
}

function wireBeatSync() {
  // 🥁 Snap cuts to beats (timeline toolbar + preview dialog)
  $('btn-snapbeats').addEventListener('click', openSnapPreview);
  $('bs-snap-close').addEventListener('click', () => $('bs-snap-modal').classList.add('hidden'));
  $('bs-snap-cancel').addEventListener('click', () => $('bs-snap-modal').classList.add('hidden'));
  $('bs-snap-apply').addEventListener('click', applySnapPreview);
  // ⚡ Auto-montage to beat (Studio · Beat sync + dialog)
  $('btn-bs-montage').addEventListener('click', openBeatMontage);
  $('bs-mg-close').addEventListener('click', () => $('bs-montage-modal').classList.add('hidden'));
  $('bs-mg-cancel').addEventListener('click', () => $('bs-montage-modal').classList.add('hidden'));
  $('bs-music').addEventListener('change', e => {
    bsMontageMusicId = e.target.value;
    updateBeatMontagePreview();
    void bsEnsureGrid(bsMontageMusicId); // fire-and-forget; the preview re-renders on arrival
  });
  $('bs-all').addEventListener('click', () => {
    bsMontageSelection = new Set((state.project.media || []).filter(m => m.kind !== 'audio').map(m => m.id));
    renderBeatMontageLists();
    updateBeatMontagePreview();
  });
  $('bs-none').addEventListener('click', () => {
    bsMontageSelection = new Set();
    renderBeatMontageLists();
    updateBeatMontagePreview();
  });
  $('bs-shot').addEventListener('input', updateBeatMontagePreview);
  $('bs-go').addEventListener('click', buildBeatMontage);
  // the lane scan kicks off with the first project state
  bsScheduleLaneScan();
}

// ---------- Sprint 39B (task-78): Retention & Pacing Toolkit GUI ----------
// The GUI surface on top of the S39-A engine (pacing.js cutDensityMap /
// holdAnalysis / patternInterruptSuggestions / pacingVerdict, commit c421aa3).
// Phase-5 research signal N23 (2027 retention-editing craft): fast explanation
// micro-cuts every 10-15s vs slow-focus holds up to 40s, pattern interrupts
// and dynamic cutting.
//
// SURFACE DECISION (documented): a Studio-PANEL surface (the 📈 Pacing card:
// verdict badge + hints, windowSec control, DOM cut-density histogram,
// suggestion list) PLUS timeline paint appends (hold shading per clip behind
// the S29 stripes LOD gate, type-coloured suggestion diamonds in the ruler
// band behind the comment-pin gate - both in timeline.js). The histogram lives
// in the panel, NOT the canvas: the canvas geometry (trackY/totalHeight) is
// fixed per-track, and a DOM bar strip stays readable at any zoom without
// touching timeline.js layout. The suggestion markers ARE canvas paint
// (drawRuler append); their click handling lives HERE (the canvas click
// listener in wirePacing) so timeline.js stays paint-only.
//
// SILENCE SOURCE DECISION (documented): cutDensityMap takes opts.silencesByMedia
// (SOURCE seconds, the autocut byMedia shape). The analysis passes the S29
// Auto Cut cache (state.autoCut.byMedia) whenever it carries entries for the
// project's video media (pacingSilenceTargets decides the target set); every
// media still missing gets an ON-DEMAND detection run through the existing
// window.api.silences path (the exact runAutoCutAnalysis IPC + options). COST
// (documented): one ffmpeg silencedetect pass per unique missing media -
// decode-bound, the same pass the Auto Cut dialog runs - sequential, with
// progress in the status line. Detections stay in the pacing session
// (state.pacing.silencesByMedia); the Auto Cut cache is NEVER written, so Auto
// Cut's own behaviour is untouched.
//
// SUGGESTION APPLY WIRING (documented, every path is an EXISTING mechanism):
//   zoom-in -> S9 keyframe path: the shipped punch-in builder
//     (keyframes.js kenBurnsPunchIn - the MOTION_PRESETS 'kenburns' build)
//     across the hold window (shifted to the hold's clip-relative position;
//     whole clip when no hold resolves), merged into clip.keyframes and
//     committed through setClipProp('keyframes') - the props.js
//     applyMotionPreset/◆-key commit path (ONE undo step). Existing scale
//     keys inside the covered window are dropped first (the punch-in owns the
//     hold's scale ramp; a colliding key at the same t would fight it).
//   cut-in  -> split+scale path: the razor's splitClipAt(clip, time) (store.js,
//     ONE pushHistory + emit inside) + setClipProp(second.id,
//     'transform.scale', 1.15, commit=false) + ONE emit('change') - the split
//     and the scale land in ONE undo step (the S38-B snap batch pattern).
//   broll   -> jump-to-time (setPlayhead) + open the 🔍 Find moment dialog
//     (openFindMoment - the spoken-word footage search carries the B-roll
//     suggestions); the footage drop itself stays a human pick.
//   graphic -> jump-to-time + open the Templates dialog (openTemplates - the
//     overlay graphics live there).
//   Every popover row also carries a plain Jump button; the engine's reason
//   string rides verbatim (numbers only - the house untrusted-data rule).
//
// SESSION STATE (documented): state.pacing = {analysed, show, windowSec, map,
// holds, suggestions, verdict, warnings, silencesByMedia, silencesSource} -
// session-only (the state.beatGrids precedent), cleared on project open/new
// (clearPacing), never persisted. After the first analysis every edit re-runs
// the PURE analysis (map/holds/suggestions/verdict) on 'change' with the
// stored silencesByMedia (no re-detection), so shading + markers + panel stay
// in sync with the timeline.
if (!state.pacing) state.pacing = pacingFreshSession();
let pacingBusy = false;      // guards the analysis run + the rescan re-entry
let pacingPopover = null;    // runtime-built detail popover (module ref, not $())
let pacingDownPt = null;     // pointerdown sample for the click-vs-drag guard

// Static key maps: the i18n static scanner reads only whole quoted keys, so
// dynamic type/verdict lookups resolve through literal-key maps (the S32-B
// chip-family precedent).
const PACING_TYPE_KEYS = Object.freeze({
  'zoom-in': 'pacing.type.zoomin',
  'cut-in': 'pacing.type.cutin',
  'broll': 'pacing.type.broll',
  'graphic': 'pacing.type.graphic'
});
const PACING_TYPE_TITLE_KEYS = Object.freeze({
  'zoom-in': 'pacing.apply.zoomin',
  'cut-in': 'pacing.apply.cutin',
  'broll': 'pacing.apply.broll',
  'graphic': 'pacing.apply.graphic'
});
const PACING_VERDICT_KEYS = Object.freeze({
  fast: 'pacing.verdict.fast',
  slow: 'pacing.verdict.slow',
  mixed: 'pacing.verdict.mixed'
});

function pacingFreshSession() {
  return {
    analysed: false, show: false, windowSec: PACING_DEFAULTS.windowSec,
    map: [], holds: [], suggestions: [], verdict: null, warnings: [],
    silencesByMedia: {}, silencesSource: 'none'
  };
}

function clearPacing() {
  state.pacing = pacingFreshSession();
  closePacingPopover();
  const chk = $('chk-pacing');
  if (chk) chk.checked = false;
  renderPacingPanel();
}

function pacingWindowSec() {
  const el = $('pacing-window');
  const v = el ? parseFloat(el.value) : NaN;
  return Number.isFinite(v) && v > 0 ? v : PACING_DEFAULTS.windowSec;
}

// On-demand silence detection for the media the cache does not cover: the
// EXACT runAutoCutAnalysis IPC + options (window.api.silences, the Auto Cut
// threshold/min-length state), sequential with per-media progress. A failed
// media warns once and counts cuts only - the analysis never blocks on it.
async function pacingDetectSilences(mediaIds) {
  const out = {};
  const total = mediaIds.length;
  let done = 0;
  for (const id of mediaIds) {
    const m = getMedia(id);
    if (!m || !m.path) { done++; continue; }
    try {
      const res = await window.api.silences(m.path, {
        thresholdDb: state.autoCut.thresholdDb,
        minSilenceSec: state.autoCut.minSilenceSec,
        mediaDuration: Number.isFinite(m.duration) ? m.duration : undefined
      });
      out[id] = (res && res.silences) || [];
    } catch (e) {
      out[id] = [];
      toast(t('pacing.medfail', { name: m.name }), 'warn', 4600);
    }
    done++;
    setStatus(t('pacing.detecting', { done, total }));
  }
  return out;
}

async function runPacingAnalysis() {
  if (pacingBusy) return;
  pacingBusy = true;
  try {
    const windowSec = pacingWindowSec();
    // SILENCE SOURCE DECISION: the S29 Auto Cut cache first (state.autoCut.byMedia),
    // on-demand ffmpeg detection for every media still missing (documented cost).
    const targets = pacingSilenceTargets(state.project); // pure helper (pacing.js)
    const silencesByMedia = {};
    const missing = [];
    for (const id of targets) {
      const sil = state.autoCut && state.autoCut.byMedia ? state.autoCut.byMedia[id] : null;
      if (Array.isArray(sil) && sil.length) silencesByMedia[id] = sil;
      else missing.push(id);
    }
    let source = 'none';
    if (missing.length && window.api && typeof window.api.silences === 'function') {
      const det = await pacingDetectSilences(missing);
      for (const [id, sil] of Object.entries(det)) {
        if (sil && sil.length) silencesByMedia[id] = sil;
      }
      source = 'detected';
    } else if (Object.keys(silencesByMedia).length) {
      source = 'cache';
    } else if (missing.length) {
      source = 'unavailable'; // no cache and no detection IPC: cuts-only windows
    }
    const res = analysePacing(state.project, { windowSec, silencesByMedia }); // pure helper (pacing.js)
    state.pacing = {
      analysed: true, show: true, windowSec,
      map: res.map, holds: res.holds, suggestions: res.suggestions,
      verdict: res.verdict, warnings: res.warnings,
      silencesByMedia, silencesSource: source
    };
    const chk = $('chk-pacing');
    if (chk) chk.checked = true; // the analysis turns the overlay on
    emit('change'); // the timeline repaints: hold shading + suggestion diamonds
    renderPacingPanel();
    toast(t('pacing.analysed', {
      windows: res.map.length, holds: res.holds.length, suggestions: res.suggestions.length
    }), 'good', 4200);
    setStatus(t('pacing.status'));
  } finally {
    pacingBusy = false;
  }
}

// Pure re-analysis after an edit (the stored silences ride - no re-detection).
// Repaints only when the map/holds/suggestions actually changed, so the common
// no-op edit does not double-paint the timeline.
function pacingRescanPure() {
  if (!state.pacing || !state.pacing.analysed || pacingBusy) return;
  const before = JSON.stringify([state.pacing.map, state.pacing.holds, state.pacing.suggestions]);
  const res = analysePacing(state.project, {
    windowSec: state.pacing.windowSec,
    silencesByMedia: state.pacing.silencesByMedia
  });
  state.pacing.map = res.map;
  state.pacing.holds = res.holds;
  state.pacing.suggestions = res.suggestions;
  state.pacing.verdict = res.verdict;
  state.pacing.warnings = res.warnings;
  renderPacingPanel();
  const after = JSON.stringify([res.map, res.holds, res.suggestions]);
  if (after !== before) redrawTimeline();
}

// ---------- panel rendering (DOM nodes + textContent only) ----------

function renderPacingPanel() {
  const pc = state.pacing;
  const empty = $('pacing-empty');
  const hist = $('pacing-histogram');
  const suggHead = $('pacing-suggestions-head');
  const suggHost = $('pacing-suggestions');
  const badgeRow = $('pacing-verdict-row');
  const hints = $('pacing-hints');
  const silLine = $('pacing-silence');
  if (!empty || !hist) return;
  if (!pc || !pc.analysed) {
    empty.classList.remove('hidden');
    hist.classList.add('hidden');
    if (suggHead) suggHead.classList.add('hidden');
    if (suggHost) suggHost.textContent = '';
    if (badgeRow) badgeRow.classList.add('hidden');
    if (hints) hints.textContent = '';
    if (silLine) silLine.textContent = '';
    return;
  }
  empty.classList.add('hidden');

  // silence-source line (the documented cache-vs-detected decision)
  if (silLine) {
    const n = Object.keys(pc.silencesByMedia || {}).length;
    if (pc.silencesSource === 'cache') silLine.textContent = t('pacing.silence.cache', { n });
    else if (pc.silencesSource === 'detected') silLine.textContent = t('pacing.silence.detected', { n });
    else if (pc.silencesSource === 'unavailable') silLine.textContent = t('pacing.silence.unavailable');
    else silLine.textContent = t('pacing.silence.none');
  }

  // verdict badge + engine verdict text + hints (engine strings ride verbatim)
  if (badgeRow) {
    const mode = pc.verdict && pc.verdict.mode ? pc.verdict.mode : 'mixed';
    const badge = $('pacing-verdict-badge');
    if (badge) {
      badge.className = 'pacing-badge ' + mode;
      badge.textContent = t(PACING_VERDICT_KEYS[mode] || 'pacing.verdict.mixed');
    }
    const vtext = $('pacing-verdict-text');
    if (vtext) vtext.textContent = (pc.verdict && pc.verdict.verdict) || '';
    badgeRow.classList.remove('hidden');
  }
  if (hints) {
    hints.textContent = '';
    for (const h of (pc.verdict && Array.isArray(pc.verdict.hints) ? pc.verdict.hints : [])) {
      const line = document.createElement('div');
      line.textContent = '· ' + h;
      hints.appendChild(line);
    }
  }

  renderPacingHistogram(hist, pc);
  renderPacingSuggestionList(suggHost, suggHead, pc);
}

// Cut-density histogram: one DOM bar per cutDensityMap window, height ∝ cut
// count (a zero-cut window keeps a 2% stub so the strip reads as a lane), a
// dark dot under bars whose window holds silences (the Auto Cut stripe hue).
// Per-bar title carries the window range + both counts (t()-built strings).
function renderPacingHistogram(host, pc) {
  host.textContent = '';
  const map = Array.isArray(pc.map) ? pc.map : [];
  if (!map.length) { host.classList.add('hidden'); return; }
  host.classList.remove('hidden');
  const head = document.createElement('div');
  head.className = 'pacing-hist-head';
  head.textContent = t('pacing.histogram.head');
  host.appendChild(head);
  let maxCuts = 0;
  for (const w of map) maxCuts = Math.max(maxCuts, Math.max(0, Number(w.cuts) || 0));
  const bars = document.createElement('div');
  bars.className = 'pacing-hist-bars';
  for (const w of map) {
    const cuts = Math.max(0, Number(w.cuts) || 0);
    const sil = Math.max(0, Number(w.silences) || 0);
    const bar = document.createElement('div');
    bar.className = 'pacing-hist-bar';
    bar.title = [
      t('pacing.histogram.window', { from: Number(w.start) || 0, to: Number(w.end) || 0 }),
      t('pacing.histogram.cuts', { n: cuts }),
      t('pacing.histogram.silences', { n: sil })
    ].join(' · ');
    const fill = document.createElement('div');
    fill.className = 'pacing-hist-fill';
    fill.style.height = (cuts > 0 ? Math.max(8, Math.round((cuts / maxCuts) * 100)) : 2) + '%';
    bar.appendChild(fill);
    if (sil > 0) {
      const dot = document.createElement('div');
      dot.className = 'pacing-hist-sil';
      bar.appendChild(dot);
    }
    bars.appendChild(bar);
  }
  host.appendChild(bars);
}

// Suggestion list: the readable surface next to the timeline diamonds (the
// 💬 comment-pin precedent - the list is where the reasons are readable).
// One row per suggestion: timecode, type badge, engine reason (verbatim),
// Jump + Apply.
function renderPacingSuggestionList(host, head, pc) {
  if (!host) return;
  host.textContent = '';
  const list = Array.isArray(pc.suggestions) ? pc.suggestions : [];
  if (head) head.classList.toggle('hidden', !list.length);
  if (!list.length) {
    const none = document.createElement('div');
    none.className = 'pacing-sugg-none';
    none.textContent = t('pacing.suggestions.none');
    host.appendChild(none);
    return;
  }
  for (const s of list) {
    const row = document.createElement('div');
    row.className = 'pacing-sugg-row';
    row.setAttribute('role', 'listitem');
    const tc = document.createElement('span');
    tc.className = 'pacing-sugg-tc';
    tc.textContent = fmtTC(Number(s.time), state.project.fps);
    const badge = document.createElement('span');
    badge.className = 'pacing-badge pacing-badge-' + s.type;
    badge.textContent = t(PACING_TYPE_KEYS[s.type] || 'pacing.type.graphic');
    const reason = document.createElement('span');
    reason.className = 'pacing-sugg-reason';
    reason.textContent = s.reason || '';
    const jump = document.createElement('button');
    jump.className = 'mini pill';
    jump.type = 'button';
    jump.textContent = t('pacing.jump');
    jump.addEventListener('click', () => {
      setPlayhead(Math.max(0, Number(s.time)));
      closePacingPopover();
    });
    const apply = document.createElement('button');
    apply.className = 'mini pill accent';
    apply.type = 'button';
    apply.textContent = t('pacing.apply');
    apply.title = t(PACING_TYPE_TITLE_KEYS[s.type] || 'pacing.apply.graphic');
    apply.addEventListener('click', () => pacingApplySuggestion(s));
    row.append(tc, badge, reason, jump, apply);
    host.appendChild(row);
  }
}

// ---------- suggestion detail popover (runtime-built; module ref, not $()) ----------

function openPacingPopover(s, clientX, clientY) {
  closePacingPopover();
  const root = document.createElement('div');
  root.className = 'pacing-popover';
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-label', t(PACING_TYPE_KEYS[s.type] || 'pacing.type.graphic'));
  const head = document.createElement('div');
  head.className = 'pacing-pop-head';
  const badge = document.createElement('span');
  badge.className = 'pacing-badge pacing-badge-' + s.type;
  badge.textContent = t(PACING_TYPE_KEYS[s.type] || 'pacing.type.graphic');
  const tc = document.createElement('span');
  tc.className = 'pacing-pop-tc';
  tc.textContent = fmtTC(Number(s.time), state.project.fps);
  const close = document.createElement('button');
  close.className = 'mini close';
  close.type = 'button';
  close.textContent = '✕';
  close.setAttribute('aria-label', t('pacing.popover.close.aria'));
  close.addEventListener('click', closePacingPopover);
  head.append(badge, tc, close);
  const reason = document.createElement('div');
  reason.className = 'pacing-pop-reason';
  reason.textContent = s.reason || '';
  const actions = document.createElement('div');
  actions.className = 'pacing-pop-actions';
  const jump = document.createElement('button');
  jump.className = 'mini pill';
  jump.type = 'button';
  jump.textContent = t('pacing.jump');
  jump.addEventListener('click', () => {
    setPlayhead(Math.max(0, Number(s.time)));
    closePacingPopover();
  });
  const apply = document.createElement('button');
  apply.className = 'mini pill accent';
  apply.type = 'button';
  apply.textContent = t('pacing.apply');
  apply.title = t(PACING_TYPE_TITLE_KEYS[s.type] || 'pacing.apply.graphic');
  apply.addEventListener('click', () => pacingApplySuggestion(s));
  actions.append(jump, apply);
  root.append(head, reason, actions);
  document.body.appendChild(root);
  // the tl-tooltip placement convention: clamp into the viewport
  const w = root.offsetWidth, h = root.offsetHeight;
  root.style.left = Math.min(clientX + 12, window.innerWidth - w - 8) + 'px';
  root.style.top = Math.min(clientY + 14, window.innerHeight - h - 8) + 'px';
  pacingPopover = root;
  // S43 (task-82) keyboard flow: the popover opens on a canvas click (pointer
  // modality, so the focus move is quiet) - land on the close button so Tab
  // starts INSIDE the popover and Esc (the wireKeys sweep) closes it from
  // anywhere. The suggestion list rows remain the keyboard-only route.
  try { close.focus({ preventScroll: true }); } catch (e) { /* never block on focus */ }
}

function closePacingPopover() {
  if (pacingPopover) { pacingPopover.remove(); pacingPopover = null; }
}

// ---------- suggestion apply (every path is an EXISTING mechanism) ----------

function pacingApplySuggestion(s) {
  if (!s || !Number.isFinite(Number(s.time))) return;
  const target = resolveSuggestionTarget(s, state.project, state.pacing ? state.pacing.holds : []); // pure helper (pacing.js)
  closePacingPopover();
  if (!target || !target.clip) { toast(t('pacing.noclip'), 'warn'); return; }
  const track = findClipTrack(target.clip.id);
  if (target.locked || (track && track.locked)) { toast(t('pacing.locked'), 'warn'); return; }
  const clip = getClip(target.clip.id);
  if (!clip) { toast(t('pacing.noclip'), 'warn'); return; }
  if (s.type === 'zoom-in') {
    pacingApplyZoomIn(clip, target.hold);
  } else if (s.type === 'cut-in') {
    pacingApplyCutIn(clip, Number(s.time));
  } else if (s.type === 'broll') {
    // jump-to-time + open the Find moment dialog (the B-roll suggestion surface)
    setPlayhead(Math.max(0, Number(s.time)));
    openFindMoment();
    toast(t('pacing.done.broll', { tc: fmtTC(Number(s.time), state.project.fps) }), 'good', 4200);
    setStatus(t('pacing.status'));
  } else {
    // graphic: jump-to-time + open the Templates dialog (overlay graphics)
    setPlayhead(Math.max(0, Number(s.time)));
    openTemplates();
    toast(t('pacing.done.graphic', { tc: fmtTC(Number(s.time), state.project.fps) }), 'good', 4200);
    setStatus(t('pacing.status'));
  }
}

// zoom-in: the S9 keyframe path - kenBurnsPunchIn (the shipped 'kenburns'
// preset builder) across the hold window, shifted to the hold's clip-relative
// position (whole clip when no hold resolves), merged + committed through
// setClipProp('keyframes') = ONE undo step (the props.js preset path).
function pacingApplyZoomIn(clip, hold) {
  const width = Number(state.project.width) || 1920;
  const height = Number(state.project.height) || 1080;
  let keys;
  if (hold && Number.isFinite(Number(hold.start)) && Number.isFinite(Number(hold.end)) && Number(hold.end) > Number(hold.start)) {
    const span = Math.max(0.5, Number(hold.end) - Number(hold.start));
    const r = kenBurnsPunchIn({ duration: span, width, height });
    const off = Math.max(0, Number(hold.start) - clip.start); // clip-relative hold start
    keys = r.keyframes.map(k => ({ ...k, t: Math.round((k.t + off) * 1000) / 1000 }));
  } else {
    const r = kenBurnsPunchIn({ duration: Math.max(0.5, clip.duration), width, height });
    keys = r.keyframes;
  }
  // the punch-in owns the covered window's scale ramp: drop existing scale
  // keys inside it (a colliding key at the same t would fight the ramp)
  const t0 = Math.min(...keys.map(k => k.t));
  const t1 = Math.max(...keys.map(k => k.t));
  const existing = Array.isArray(clip.keyframes) ? clip.keyframes : [];
  const kept = existing.filter(k => !(k && k.prop === 'scale' && Number.isFinite(Number(k.t))
    && Number(k.t) >= t0 - 1e-6 && Number(k.t) <= t1 + 1e-6));
  if (setClipProp(clip.id, 'keyframes', kept.concat(keys))) {
    // S54-B: capture the committed keyframes while a macro session is active.
    // The bare setClipProp commit shape above stays byte-identical (the S39-B
    // golden pin owns it), so the capture rides the engine's programmatic
    // recordOp after the commit - op-identical to a wrapper capture (no
    // created ids are involved). Capture must never block the commit.
    if (macro.isRecording()) {
      try { macro.recordOp('setClipProp', { clipId: clip.id, key: 'keyframes', value: kept.concat(keys) }); } catch (e) { /* capture is best-effort */ }
    }
    selectClip(clip.id); // the Motion section shows the new keys
    toast(t('pacing.done.zoomin'), 'good');
    setStatus(t('pacing.status'));
  }
}

// cut-in: split+scale path - splitClipAt carries ONE pushHistory + emit; the
// scale rides commit=false so both land in ONE undo step (S38-B batch pattern).
function pacingApplyCutIn(clip, time) {
  const second = splitClipAt(clip, time);
  if (!second) { toast(t('pacing.nosplit'), 'warn'); return; }
  setClipProp(second.id, 'transform.scale', 1.15, false);
  emit('change');
  toast(t('pacing.done.cutin'), 'good');
  setStatus(t('pacing.status'));
}

function wirePacing() {
  $('btn-pacing-analyse').addEventListener('click', () => { void runPacingAnalysis(); });
  // windowSec control: re-analyse the pure pass when a session exists
  $('pacing-window').addEventListener('change', () => {
    if (state.pacing && state.pacing.analysed && !pacingBusy) {
      state.pacing.windowSec = pacingWindowSec();
      pacingRescanPure();
    }
  });
  $('chk-pacing').addEventListener('change', (e) => {
    state.pacing.show = !!e.target.checked;
    redrawTimeline();
  });
  // Suggestion-marker click: the canvas is owned by timeline.js (paint-only),
  // so the hit test rides a click listener HERE. pointerdown samples the press
  // point; the click only counts when the pointer barely moved (a ruler scrub
  // that ends near a diamond must not pop the popover). Geometry mirrors
  // timeline.js: content coords via getBoundingClientRect (its comment at the
  // hit-test), RULER_H = 34, HEADER_W = 186, pxPerSec = 50 * zoom, |dx| <= 7
  // (the marker-flag hit radius).
  const canvasEl = $('timeline-canvas');
  canvasEl.addEventListener('pointerdown', (e) => {
    pacingDownPt = (e.button === 0) ? { x: e.clientX, y: e.clientY } : null;
  });
  canvasEl.addEventListener('click', (e) => {
    if (!pacingDownPt) return;
    const moved = Math.abs(e.clientX - pacingDownPt.x) + Math.abs(e.clientY - pacingDownPt.y);
    pacingDownPt = null;
    if (moved > 5) return;
    const pc = state.pacing;
    if (!pc || !pc.analysed || !pc.show || !Array.isArray(pc.suggestions) || !pc.suggestions.length) return;
    const rect = canvasEl.getBoundingClientRect();
    const mx = e.clientX - rect.left, my = e.clientY - rect.top; // content coords
    const scrollHost = $('timeline-scroll');
    const st = scrollHost ? scrollHost.scrollTop : 0;
    if (my < st + 34 - 13 || my > st + 34 + 5) return; // the ruler band only
    const pps = 50 * (Number(state.zoom) || 1);
    for (const s of pc.suggestions) {
      if (!s || !Number.isFinite(Number(s.time))) continue;
      const sx = 186 + Number(s.time) * pps;
      if (Math.abs(mx - sx) <= 7) { openPacingPopover(s, e.clientX, e.clientY); return; }
    }
  });
  // outside click closes the popover (the pointerdown runs BEFORE the click
  // that would open a new one, so re-clicking a diamond re-opens cleanly)
  document.addEventListener('pointerdown', (e) => {
    if (pacingPopover && !pacingPopover.contains(e.target)) closePacingPopover();
  });
  renderPacingPanel(); // the empty state rides the data-i18n defaults until analysis
}

// ---------- audio chain builder (Sprint 40B, task-79) ----------
// The Studio-panel 🎛 Audio chain card: the per-track processing-chain editor
// on top of the S40-A engine (audiochain.js). DESIGN DECISIONS (documented):
//   - SURFACE: the timeline track headers are canvas-owned by timeline.js
//     (paint-only, outside this sprint's write scope), so the builder rides
//     the Studio panel with a TRACK SELECTOR - the S38-B beat-sync / S39-B
//     pacing card precedent. Both track kinds accept chains (store.js: the
//     mix treats a video track's embedded audio as music, and the exporter's
//     per-track audio path covers every audio label uniformly), so the
//     selector lists every track.
//   - STATE: session-local (the acbTrackId + acbStages pair below), never
//     project state until Save. Editing never pushes history; Save/Clear are
//     the store APIs - ONE history step each - and the editor reloads from
//     the store afterwards so what the user sees is what will export
//     (clamping/dedupe applied by normalizeChain on the write path).
//   - BYPASS: editor-only, SKIP semantics - see the audiochain.js S40-B
//     header. Bypassed stages stay in the list (settings intact), drop out
//     of the preview AND of the saved chain; the preview always shows
//     exactly what the exporter would run on a save right now.
//   - DIRTY: acbDirtyJson (canonical normalizeChain over the effective
//     chain) vs the stored chain - the indicator can never disagree with
//     the store's no-op policy, and Save stays disabled while clean.
//   - ONE STAGE PER TYPE: the engine's first-wins dedupe policy is enforced
//     up front in the GUI - stage types already in the chain are disabled
//     in the add select (the store would drop a duplicate anyway).
//   - PRESET SELECT: an ACTION control (fills the editor; resets to the
//     placeholder after applying) - not persisted state; the editor is the
//     source of truth, the four CHAIN_PRESETS are starters. The existing
//     Sound-card voice presets are untouched (separate surface).
let acbTrackId = null; // the track the editor is editing (session-local)
let acbStages = [];    // editor state: [{ id, params, bypass }] (session-local)

// Localized labels for the engine's data records (the S26-B dataLabel-style
// literal-key map precedent - audiochain.js stays i18n-free by contract, so
// the catalog keys resolve HERE at render time; a miss falls back to the
// record's own English field, never the key string).
const ACB_STAGE_NAME_KEYS = {
  gate: 'acb.stage.gate',
  noiseRemove: 'acb.stage.noiseRemove',
  eq: 'acb.stage.eq',
  compressor: 'acb.stage.compressor',
  loudnorm: 'acb.stage.loudnorm',
  volume: 'acb.stage.volume'
};
const ACB_PRESET_NAME_KEYS = {
  podcastVoice: 'acb.preset.podcastVoice',
  punchy: 'acb.preset.punchy',
  asmr: 'acb.preset.asmr',
  broadcast: 'acb.preset.broadcast'
};
const ACB_PARAM_LABEL_KEYS = {
  thresholdDb: 'acb.param.thresholdDb', ratio: 'acb.param.ratio',
  attackMs: 'acb.param.attackMs', releaseMs: 'acb.param.releaseMs',
  makeup: 'acb.param.makeup', detection: 'acb.param.detection',
  noiseFloorDb: 'acb.param.noiseFloorDb', reductionDb: 'acb.param.reductionDb',
  trackNoise: 'acb.param.trackNoise', bassGainDb: 'acb.param.bassGainDb',
  bassFreqHz: 'acb.param.bassFreqHz', trebleGainDb: 'acb.param.trebleGainDb',
  trebleFreqHz: 'acb.param.trebleFreqHz', targetLufs: 'acb.param.targetLufs',
  truePeakDb: 'acb.param.truePeakDb', lra: 'acb.param.lra',
  linear: 'acb.param.linear', gain: 'acb.param.gain'
};
const ACB_ENUM_VALUE_KEYS = { rms: 'acb.enum.rms', peak: 'acb.enum.peak' };

const acbStageName = (id) => (ACB_STAGE_NAME_KEYS[id] ? t(ACB_STAGE_NAME_KEYS[id]) : (CHAIN_STAGES[id] ? CHAIN_STAGES[id].name : id));
const acbPresetName = (id) => (ACB_PRESET_NAME_KEYS[id] ? t(ACB_PRESET_NAME_KEYS[id]) : id);
const acbTrackName = (id) => (getTrack(id) || {}).name || id;

// ---- session state helpers ----
function acbDefaultTrackId() {
  const tracks = (state.project && state.project.tracks) || [];
  const audio = tracks.find(tr => tr.kind === 'audio'); // an audio track first
  return (audio || tracks[0] || { id: null }).id;
}
function acbLoadStages(trackId) {
  const saved = trackId ? getTrackAudioChain(trackId) : null; // normalized copy or null
  acbStages = (saved || []).map(s => ({ id: s.id, params: { ...s.params }, bypass: false }));
}
function acbHasSaved() {
  return !!acbTrackId && !!getTrackAudioChain(acbTrackId);
}
function acbIsDirty() {
  if (!acbTrackId) return false;
  return acbDirtyJson(acbStages) !== acbDirtyJson(getTrackAudioChain(acbTrackId));
}

// ---- rendering ----
function renderAcbTrackOptions() {
  const sel = $('acb-track');
  if (!sel) return;
  sel.innerHTML = '';
  const tracks = (state.project && state.project.tracks) || [];
  if (!tracks.length) {
    const o = document.createElement('option');
    o.value = '';
    o.textContent = t('acb.track.none');
    sel.appendChild(o);
    return;
  }
  for (const tr of tracks) {
    const o = document.createElement('option');
    o.value = tr.id;
    const icon = tr.kind === 'audio' ? '🎧' : '🎬'; // timeline.js chip parity
    const saved = getTrackAudioChain(tr.id) ? ' · ' + t('acb.track.haschain') : '';
    o.textContent = `${icon} ${tr.name}${saved}`;
    sel.appendChild(o);
  }
  sel.value = acbTrackId && tracks.some(tr => tr.id === acbTrackId) ? acbTrackId : (tracks[0] || { id: '' }).id;
}
function renderAcbPresetOptions() {
  const sel = $('acb-preset');
  if (!sel) return;
  const cur = sel.value;
  sel.innerHTML = '';
  const ph = document.createElement('option');
  ph.value = '';
  ph.textContent = t('acb.preset.pick');
  sel.appendChild(ph);
  for (const id of CHAIN_PRESET_IDS) {
    const o = document.createElement('option');
    o.value = id;
    o.textContent = acbPresetName(id);
    sel.appendChild(o);
  }
  sel.value = CHAIN_PRESET_IDS.includes(cur) ? cur : '';
}
function renderAcbAddTypes() {
  const sel = $('acb-add-type');
  if (!sel) return;
  sel.innerHTML = '';
  for (const id of CHAIN_STAGE_IDS) {
    const o = document.createElement('option');
    o.value = id;
    o.textContent = acbStageName(id);
    sel.appendChild(o);
  }
  acbRefreshAddTypes();
}
// One stage per type (the engine's dedupe policy): types already in the
// chain are disabled in the add select.
function acbRefreshAddTypes() {
  const sel = $('acb-add-type');
  if (!sel) return;
  const inChain = new Set(acbStages.map(s => s.id));
  for (const o of sel.options) o.disabled = inChain.has(o.value);
}

function acbMiniBtn(act, disabled, label, glyph, extraClass) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'mini' + (extraClass ? ' ' + extraClass : '');
  b.dataset.act = act;
  b.disabled = !!disabled;
  b.textContent = glyph;
  b.setAttribute('aria-label', label); // icon-only: a11y name (S8 convention)
  b.title = label;
  return b;
}

function acbBuildParamControl(stage, pkey, spec) {
  const wrap = document.createElement('div');
  wrap.className = 'acb-param';
  const label = ACB_PARAM_LABEL_KEYS[pkey] ? t(ACB_PARAM_LABEL_KEYS[pkey]) : pkey;
  if (spec.type === 'boolean') {
    const lab = document.createElement('label');
    lab.className = 'chk';
    const inp = document.createElement('input');
    inp.type = 'checkbox';
    inp.dataset.pkey = pkey;
    inp.checked = stage.params[pkey] === true;
    const txt = document.createElement('span');
    txt.textContent = label;
    lab.append(inp, txt);
    wrap.appendChild(lab);
    return wrap;
  }
  const labEl = document.createElement('span');
  labEl.className = 'acb-param-label';
  labEl.textContent = spec.unit ? `${label} (${spec.unit})` : label;
  wrap.appendChild(labEl);
  // S43 (task-82) a11y: the visible label is a bare span (layout), so the
  // controls themselves carry the accessible name - otherwise the enum select
  // and the range/number pair announce as unnamed controls.
  const paramName = labEl.textContent;
  if (spec.type === 'enum') {
    const sel = document.createElement('select');
    sel.dataset.pkey = pkey;
    sel.setAttribute('aria-label', paramName);
    for (const v of spec.enum) {
      const o = document.createElement('option');
      o.value = v;
      o.textContent = ACB_ENUM_VALUE_KEYS[v] ? t(ACB_ENUM_VALUE_KEYS[v]) : v;
      sel.appendChild(o);
    }
    sel.value = stage.params[pkey];
    wrap.appendChild(sel);
    return wrap;
  }
  // number: range slider + number input, schema range + derived step
  // (acbParamStep - the S40-B pure helper; every preset value representable)
  const step = acbParamStep(spec);
  const value = Number.isFinite(Number(stage.params[pkey])) ? Number(stage.params[pkey]) : spec.default;
  const range = document.createElement('input');
  range.type = 'range';
  range.dataset.pkey = pkey;
  range.setAttribute('aria-label', paramName);
  range.min = String(spec.min);
  range.max = String(spec.max);
  range.step = String(step);
  range.value = String(clamp(value, spec.min, spec.max));
  const num = document.createElement('input');
  num.type = 'number';
  num.dataset.pkey = pkey;
  num.setAttribute('aria-label', paramName);
  num.min = String(spec.min);
  num.max = String(spec.max);
  num.step = String(step);
  num.value = String(value);
  wrap.append(range, num);
  return wrap;
}

function acbBuildStageRow(stage, i) {
  const row = document.createElement('div');
  row.className = 'acb-stage' + (stage.bypass ? ' bypassed' : '');
  row.dataset.idx = String(i);
  row.setAttribute('role', 'listitem');
  const schema = CHAIN_STAGES[stage.id];
  // ---- head: bypass toggle + name + reorder/remove ----
  const head = document.createElement('div');
  head.className = 'acb-stage-head';
  const byp = document.createElement('label');
  byp.className = 'chk acb-bypass';
  const bypInput = document.createElement('input');
  bypInput.type = 'checkbox';
  bypInput.dataset.act = 'bypass';
  bypInput.checked = !!stage.bypass;
  bypInput.setAttribute('aria-label', t('acb.bypass'));
  bypInput.title = t('acb.bypass.hint'); // skip semantics, documented
  const bypText = document.createElement('span');
  bypText.textContent = t('acb.bypass');
  byp.append(bypInput, bypText);
  const name = document.createElement('span');
  name.className = 'acb-stage-name';
  name.textContent = acbStageName(stage.id);
  head.append(byp, name);
  const spacer = document.createElement('span');
  spacer.className = 'tb-spacer';
  head.appendChild(spacer);
  head.appendChild(acbMiniBtn('up', i === 0, t('acb.up'), '↑'));
  head.appendChild(acbMiniBtn('down', i === acbStages.length - 1, t('acb.down'), '↓'));
  head.appendChild(acbMiniBtn('remove', false, t('acb.remove'), '✕', 'acb-del'));
  row.appendChild(head);
  // ---- params: schema-driven controls ----
  const params = document.createElement('div');
  params.className = 'acb-stage-params';
  for (const [pkey, spec] of Object.entries(schema.params)) {
    params.appendChild(acbBuildParamControl(stage, pkey, spec));
  }
  row.appendChild(params);
  return row;
}

function renderAcbStages() {
  const host = $('acb-stages');
  if (!host) return;
  host.innerHTML = '';
  const empty = $('acb-empty');
  if (empty) {
    // t()-at-render (no data-i18n on the element: the message is dynamic)
    empty.textContent = acbTrackId ? t('acb.empty.stages') : t('acb.track.none');
    empty.classList.toggle('hidden', !!acbTrackId && acbStages.length > 0);
  }
  acbStages.forEach((stage, i) => host.appendChild(acbBuildStageRow(stage, i)));
  acbRefreshAddTypes();
  updateAcbLive();
}

// The live filter-string preview + the Save/Clear button states.
function updateAcbPreview() {
  const el = $('acb-preview');
  if (!el) return;
  const filters = acbTrackId ? chainToFilters(acbEffectiveChain(acbStages)) : '';
  el.textContent = filters || t('acb.preview.empty');
  el.classList.toggle('acb-preview-empty', !filters);
}
function updateAcbButtons() {
  const noTrack = !acbTrackId;
  const dirty = acbIsDirty();
  const dirtyEl = $('acb-dirty');
  if (dirtyEl) dirtyEl.classList.toggle('hidden', !dirty);
  const saveBtn = $('acb-save');
  if (saveBtn) saveBtn.disabled = noTrack || !dirty;
  const clearBtn = $('acb-clear');
  if (clearBtn) clearBtn.disabled = noTrack || !acbHasSaved();
  const addBtn = $('acb-add');
  if (addBtn) addBtn.disabled = noTrack;
  // the two selectors are inert without a track (the option list says why)
  const trackSel = $('acb-track');
  if (trackSel) trackSel.disabled = noTrack;
  const presetSel = $('acb-preset');
  if (presetSel) presetSel.disabled = noTrack;
}
function updateAcbLive() {
  updateAcbPreview();
  updateAcbButtons();
}

function renderAcbAll() {
  renderAcbTrackOptions();
  renderAcbPresetOptions();
  renderAcbAddTypes();
  renderAcbStages();
}

// ---- actions ----
// Project lifecycle: the session is local to the old project (the clearPacing
// precedent in openProjectPath/doNew).
function acbResetSession() {
  acbTrackId = null;
  acbStages = [];
  acbTrackId = acbDefaultTrackId();
  acbLoadStages(acbTrackId);
  renderAcbAll();
}

// Every store change: the selector refreshes (names/kinds/chain badges), the
// selection falls back when its track vanished, and the editor follows the
// store ONLY while it holds no unsaved edits (the dirty indicator re-baselines
// against the new stored chain - undo after a save surfaces as "unsaved"
// until re-saved; the S38-B session-cache precedent). Registered as its own
// 'change' subscriber (the bus stacks listeners) so the pinned S38-B/S39-B
// on('change') line stays untouched.
function acbOnStoreChange() {
  if (acbTrackId && !getTrack(acbTrackId)) acbTrackId = null; // removed under us
  if (!acbTrackId) acbTrackId = acbDefaultTrackId();
  renderAcbTrackOptions();
  if (!acbIsDirty()) acbLoadStages(acbTrackId);
  renderAcbStages();
}

function acbApplyPreset(id) {
  const sel = $('acb-preset');
  const chain = presetChain(id); // fresh mutable deep copy, or null
  if (!chain || !acbTrackId) {
    if (sel) sel.value = ''; // action control: never stick on an applied value
    if (chain) toast(t('acb.track.none'), 'warn'); // a real preset, but no track to edit
    return;
  }
  acbStages = chain.map(s => ({ id: s.id, params: { ...s.params }, bypass: false }));
  if (sel) sel.value = ''; // action control: reset after applying
  renderAcbStages();
  toast(t('acb.applied', { p: acbPresetName(id) }), 'info', 3200);
}

function acbAddStage() {
  if (!acbTrackId) return;
  const sel = $('acb-add-type');
  const id = sel ? sel.value : '';
  if (!CHAIN_STAGE_IDS.includes(id)) return;
  if (acbStages.some(s => s.id === id)) {
    // unreachable while the option is disabled - defence in depth
    toast(t('acb.nodup', { stage: acbStageName(id) }), 'warn');
    return;
  }
  acbStages.push({ id, params: { ...CHAIN_STAGES[id].defaults }, bypass: false });
  renderAcbStages();
}

// Save: ONE history step via the store API. The store is the source of
// truth after the write (clamping/dedupe applied by normalizeChain), so the
// editor reloads from it. An empty effective chain CLEARS the entry (the
// store never stores empty lists - the documented policy).
function acbSaveChain() {
  if (!acbTrackId) return;
  const effective = acbEffectiveChain(acbStages);
  const ok = setTrackAudioChain(acbTrackId, effective);
  acbLoadStages(acbTrackId); // reflect the store (repairs + bypass exclusions)
  renderAcbStages();
  if (!ok) { toast(t('acb.noop'), 'info'); return; }
  toast(effective.length
    ? t('acb.saved', { track: acbTrackName(acbTrackId) })
    : t('acb.saved.empty', { track: acbTrackName(acbTrackId) }), 'good');
}

// Clear: ONE history step via the store API (absent entry -> false, no step).
function acbClearChain() {
  if (!acbTrackId) return;
  if (!clearTrackAudioChain(acbTrackId)) { toast(t('acb.noop'), 'info'); return; }
  acbStages = [];
  renderAcbStages();
  toast(t('acb.cleared', { track: acbTrackName(acbTrackId) }), 'good');
}

// Copy: the preview is selectable CSS; the button tries the clipboard API
// first (Electron renderer), then falls back to select-the-text + Ctrl+C.
async function acbCopyPreview() {
  const el = $('acb-preview');
  if (!el) return;
  const text = el.textContent;
  if (!text || text === t('acb.preview.empty')) return;
  try {
    await navigator.clipboard.writeText(text);
    toast(t('acb.copied'), 'good', 2000);
  } catch (e) {
    try {
      const range = document.createRange();
      range.selectNodeContents(el);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      toast(t('acb.copy.select'), 'info', 3200);
    } catch (e2) {
      toast(t('acb.copy.fail'), 'warn');
    }
  }
}

// ---- delegated stage-row events (runtime-built rows: the container
// delegation means no element-id lookups - the ui-wiring id contract stays
// clean because every id app.js queries exists in index.html) ----
function acbOnStageEvent(e) {
  const row = e.target.closest ? e.target.closest('.acb-stage') : null;
  if (!row) return;
  const idx = Number(row.dataset.idx);
  const stage = acbStages[idx];
  if (!stage) return;
  const act = e.target.dataset ? e.target.dataset.act : undefined;
  if (e.type === 'click') {
    if (act === 'up' && idx > 0) {
      [acbStages[idx - 1], acbStages[idx]] = [acbStages[idx], acbStages[idx - 1]];
      renderAcbStages();
    } else if (act === 'down' && idx < acbStages.length - 1) {
      [acbStages[idx + 1], acbStages[idx]] = [acbStages[idx], acbStages[idx + 1]];
      renderAcbStages();
    } else if (act === 'remove') {
      acbStages.splice(idx, 1);
      renderAcbStages();
    }
    return;
  }
  if (act === 'bypass') {
    if (e.type === 'change') {
      // SKIP semantics (audiochain.js S40-B header): the stage drops out of
      // the preview AND the saved chain; the row keeps its settings.
      stage.bypass = e.target.checked;
      row.classList.toggle('bypassed', stage.bypass);
      updateAcbLive();
    }
    return;
  }
  const pkey = e.target.dataset ? e.target.dataset.pkey : undefined;
  if (!pkey) return;
  const spec = CHAIN_STAGES[stage.id] ? CHAIN_STAGES[stage.id].params[pkey] : null;
  if (!spec) return;
  if (spec.type === 'boolean') {
    if (e.type === 'change') { stage.params[pkey] = e.target.checked; updateAcbLive(); }
    return;
  }
  if (spec.type === 'enum') {
    if (e.type === 'change' && spec.enum.includes(e.target.value)) {
      stage.params[pkey] = e.target.value;
      updateAcbLive();
    }
    return;
  }
  // number params: 'input' syncs the sibling control WITHOUT a re-render
  // (keeps focus/selection while typing); 'change' clamps into the schema
  // range in place. Raw out-of-range values never corrupt anything - the
  // preview + dirty comparison repair through normalizeChain, and the store
  // clamps on save.
  if (e.type === 'input') {
    const v = parseFloat(e.target.value);
    if (!Number.isFinite(v)) return;
    stage.params[pkey] = v;
    const sibSel = e.target.type === 'range'
      ? `input[type=number][data-pkey="${pkey}"]`
      : `input[type=range][data-pkey="${pkey}"]`;
    const sib = row.querySelector(sibSel);
    if (sib) sib.value = String(clamp(v, spec.min, spec.max));
    updateAcbLive();
    return;
  }
  if (e.type === 'change') {
    const v = parseFloat(e.target.value);
    if (!Number.isFinite(v)) return;
    const c = clamp(v, spec.min, spec.max);
    stage.params[pkey] = c;
    for (const el of row.querySelectorAll(`[data-pkey="${pkey}"]`)) el.value = String(c);
    updateAcbLive();
  }
}

function wireAudioChainBuilder() {
  if (!$('acb-card')) return; // the card ships with the Studio panel; guard
  // the default track is resolved BEFORE the selector renders, so the select
  // shows the track the editor actually loaded (audio track first)
  if (!acbTrackId) acbTrackId = acbDefaultTrackId();
  acbLoadStages(acbTrackId);
  renderAcbAll();
  $('acb-track').addEventListener('change', e => {
    acbTrackId = e.target.value || null;
    acbLoadStages(acbTrackId);
    renderAcbStages();
  });
  $('acb-preset').addEventListener('change', e => { acbApplyPreset(e.target.value); });
  $('acb-add').addEventListener('click', acbAddStage);
  $('acb-save').addEventListener('click', acbSaveChain);
  $('acb-clear').addEventListener('click', acbClearChain);
  $('acb-copy').addEventListener('click', () => { void acbCopyPreview(); });
  const stages = $('acb-stages');
  stages.addEventListener('click', acbOnStageEvent);
  stages.addEventListener('change', acbOnStageEvent);
  stages.addEventListener('input', acbOnStageEvent);
  // the session follows the project lifecycle (openProjectPath/doNew reset
  // it via acbResetSession) + every store change + locale switches
  on('change', acbOnStoreChange); // Sprint 40B: the bus stacks subscribers
  onLocaleChange(() => { renderAcbAll(); }); // Sprint 40B: t()-driven DOM
}

// ---------- ducking editor (Sprint 62B, task-110) ----------
// The Ducking Editor & Sidechain Routing GUI on top of the S62-A engine
// (renderer/js/ducking.js - READ-ONLY). DESIGN DECISIONS (documented):
//   - SURFACE (house placement): the editor rides the Studio panel's audio
//     surface as its own 🎚 Ducking card, directly under the 🎚 Sound card
//     whose ducking gate (mix.ducking) it refines - the house's two
//     candidates were this or a section inside the S40-B audio-chain card,
//     and the standalone card wins because ducking is a PROJECT-level
//     final-mix decision (the Sound card's gate + the export dialog's
//     per-render override) while the audio-chain card is per-track; the four
//     param controls + sidechain picker + live filter preview also need the
//     room. Fixed containers live in index.html; the source picker's options
//     are runtime-built (the #acb-track precedent).
//   - STATE: session-local (dkState), the acbStages precedent - editing
//     never pushes history; 💾 Apply is the store commit (setMix, ONE undo
//     step: duckingParams persists on the project mix + the enable toggle
//     arms the mix.ducking gate together). The session reloads from the
//     project lifecycle (openProjectPath/doNew/template-install reset it via
//     dkResetSession) and follows the store ONLY while it holds no unsaved
//     edits (the acbOnStoreChange precedent).
//   - RANGES: every param control carries the DUCKING_SCHEMA min/max (the
//     schema is the single source of truth - the GUI never invents a range);
//     the engine's normalizeDucking repairs anything junk still reaches it.
//   - PREVIEW: duckingFilterArgs of the CURRENT editor state - the exact
//     sidechaincompress string the model composes (byte-parity with the
//     shipped exporter ducking at the defaults). The GUI never hand-shapes
//     a filter string. Disabled -> the engine emits null and the preview
//     says so.
//   - INTEGRATION SEAM (documented loudly): exportJobs carries the model on
//     EVERY job's settings as duckingParams + duckingFilter (the S61-B
//     loudness-carrier precedent). The READ-ONLY exporter's ducking stage is
//     the shipped hardcoded sidechaincompress (threshold=0.05 linear - the
//     ducking.js header documents its functional identity with the -26 dB
//     default) and consumes only the boolean ducking key; the carrier keys
//     are the app-side contract (queue restart snapshot + CLI/batch
//     consumers + a future exporter ducking-awareness read them). exporter.js
//     is NOT modified this sprint.
//   - BYTE-STABILITY DEFAULT: dkState starts at normalizeDucking(null) =
//     exactly DUCKING_DEFAULTS (silent), so an untouched editor changes
//     nothing - the shipped ducking stays the default behaviour, and the
//     export summary keeps the shipped 'auto-ducking' literal (the edited
//     model names its own numbers there instead).
//   - RESEARCH N38: sidechain/ducking is a craft with routing + recovery
//     decisions - the compressor rides the sound you want to duck, the
//     picker follows the trigger path (resolveSidechainSource over the
//     project tracks, voice-role auto-resolution included), and the release
//     control is the "set recovery by ear" decision.
let dkState = normalizeDucking(null); // session-local editor model (defaults = the shipped ducking)

// The param controls = the DUCKING_SCHEMA number keys in schema order
// (threshold/ratio/attack/release) - bound to the schema, never hand-listed
// ranges; sidechainSource/enabled get their own controls below.
const DK_PARAM_KEYS = Object.keys(DUCKING_SCHEMA).filter(k => DUCKING_SCHEMA[k].type === 'number');

const dkTracks = () => ((state.project && state.project.tracks) || []);

// The resolved trigger track (the engine's routing rules own the fallbacks:
// track id -> role token -> first voice track -> null). warnings stay null -
// the picker only ever sends schema-canonical values; the engine's repair
// notices would have no caller surface here.
const dkResolvedSource = () => resolveSidechainSource(dkTracks(), dkState.sidechainSource, null);

// Canonical unsaved-edits comparison (the acbDirtyJson stance): both sides
// ride normalizeDucking, so the badge can never disagree with the engine's
// repair policy (normalizeDucking emits the schema keys in a fixed order, so
// the JSON comparison is deterministic).
function dkIsDirty() {
  const mix = (state.project && state.project.mix) || {};
  return JSON.stringify(normalizeDucking(dkState)) !== JSON.stringify(normalizeDucking(mix.duckingParams));
}

// ---- rendering ----
function renderDuckSourceOptions() {
  const sel = $('dk-source');
  if (!sel) return;
  const keep = dkState.sidechainSource;
  sel.innerHTML = '';
  const voice = document.createElement('option');
  voice.value = 'voice'; // the role token the shipped ducking resolves (the default)
  voice.textContent = t('dk.source.voice');
  sel.appendChild(voice);
  for (const tr of dkTracks()) {
    const o = document.createElement('option');
    o.value = tr.id;
    const icon = tr.kind === 'audio' ? '🎧' : '🎬'; // timeline.js chip parity (the acb precedent)
    const role = typeof tr.role === 'string' && tr.role !== '' ? ' · ' + tr.role : '';
    o.textContent = `${icon} ${tr.name}${role}`;
    sel.appendChild(o);
  }
  // Keep the selection while the value is still among the options; a vanished
  // track id shows the voice default (the engine's resolveSidechainSource
  // fallback matches: unknown source -> the first voice track).
  sel.value = [...sel.options].some(o => o.value === keep) ? keep : 'voice';
}

// LIVE FILTER-STRING PREVIEW: duckingFilterArgs of the current editor state
// (the engine normalizes + repairs; the emitted string is always the exact
// sidechaincompress shape the model composes). Disabled -> null -> the
// disabled line.
function renderDuckPreview() {
  const el = $('dk-preview');
  if (!el) return;
  const filter = duckingFilterArgs(dkState);
  el.classList.toggle('dk-preview-off', filter === null);
  el.textContent = filter === null ? t('dk.preview.disabled') : filter;
}

function renderDuckTrigger() {
  const el = $('dk-trigger-sum');
  if (!el) return;
  const src = dkResolvedSource();
  el.textContent = src
    ? t('dk.trigger.resolved', { name: src.name || src.id })
    : t('dk.trigger.none');
}

// Picker state -> DOM: controls, dirty badge + Apply gate, trigger line,
// preview, then the export summary (the edited model names itself there).
// skipControls = the param 'input' path (keeps focus/caret while typing -
// the acbOnStageEvent precedent); everything else still refreshes.
function updateDkUI(skipControls = false) {
  if (!skipControls) {
    const en = $('dk-enabled');
    if (en) en.checked = !!dkState.enabled;
    for (const key of DK_PARAM_KEYS) {
      const spec = DUCKING_SCHEMA[key];
      const r = $('dk-' + key);
      const n = $('dk-' + key + '-num');
      if (r) r.value = String(clamp(dkState[key], spec.min, spec.max));
      if (n) n.value = String(dkState[key]);
    }
    const sel = $('dk-source');
    if (sel && [...sel.options].some(o => o.value === dkState.sidechainSource)) sel.value = dkState.sidechainSource;
  }
  const dirty = dkIsDirty();
  const badge = $('dk-dirty');
  if (badge) badge.classList.toggle('hidden', !dirty);
  const apply = $('dk-apply');
  if (apply) apply.disabled = !dirty; // Apply stays disabled while clean (the acb Save stance)
  renderDuckTrigger();
  renderDuckPreview();
  updateExportSummary();
}

// ---- actions ----
// 💾 Apply: ONE undo step via setMix - the normalized model persists on the
// project mix (duckingParams round-trips the .ncproj: validate.js fills
// MIX_DEFAULTS keys but never prunes unknown ones, the loudnessTarget
// precedent) and the enable toggle arms the mix.ducking gate in the SAME
// step, so the Sound card's checkbox stays honest.
function dkApplyNow() {
  const model = normalizeDucking(dkState);
  setMix({ ducking: model.enabled, duckingParams: model });
  const mixDk = $('mix-ducking');
  if (mixDk) mixDk.checked = model.enabled;
  updateDkUI();
  toast(t('dk.applied'), 'good', 3200);
}

// ↺ Reset to defaults: an ACTION control (fills the editor; the acb preset
// semantics) - the defaults ARE the shipped ducking (normalizeDucking(null)
// is silent by contract). Apply persists them.
function dkResetNow() {
  dkState = normalizeDucking(null);
  renderDuckSourceOptions();
  updateDkUI();
  toast(t('dk.reset.done'), 'info', 3200);
}

// Copy: the preview is selectable CSS; the button tries the clipboard API
// first (Electron renderer), then falls back to select-the-text + Ctrl+C
// (the acbCopyPreview pattern).
async function dkCopyPreview() {
  const el = $('dk-preview');
  if (!el) return;
  const text = el.textContent;
  if (!text || text === t('dk.preview.disabled')) return;
  try {
    await navigator.clipboard.writeText(text);
    toast(t('acb.copied'), 'good', 2200);
  } catch (e) {
    const range = document.createRange();
    range.selectNodeContents(el);
    const selection = window.getSelection();
    if (selection) { selection.removeAllRanges(); selection.addRange(range); }
    toast(t('acb.copy.select'), 'warn', 4200);
  }
}

// Param controls: 'input' syncs the sibling control WITHOUT a re-render of
// both inputs (keeps focus/selection while typing) and stores the raw value -
// the preview repairs through normalizeDucking; 'change' clamps into the
// schema range in place (the acbOnStageEvent number-param precedent).
function dkOnParamEvent(e) {
  const el = e.target;
  const key = el.id.replace(/^dk-/, '').replace(/-num$/, '');
  if (!DK_PARAM_KEYS.includes(key)) return;
  const spec = DUCKING_SCHEMA[key];
  if (e.type === 'input') {
    const v = parseFloat(el.value);
    if (!Number.isFinite(v)) return;
    dkState[key] = v;
    const sib = $(el.type === 'range' ? `dk-${key}-num` : `dk-${key}`);
    if (sib) sib.value = String(clamp(v, spec.min, spec.max));
    updateDkUI(true);
    return;
  }
  if (e.type === 'change') {
    const v = parseFloat(el.value);
    if (!Number.isFinite(v)) return;
    const c = clamp(v, spec.min, spec.max);
    dkState[key] = c;
    for (const id of [`dk-${key}`, `dk-${key}-num`]) {
      const s = $(id);
      if (s) s.value = String(c);
    }
    updateDkUI();
  }
}

// Project lifecycle + store: the source options refresh (track names/kinds
// may have changed) and the editor follows the store ONLY while it holds no
// unsaved edits (undo after an Apply surfaces as "unsaved" until re-applied -
// the acbOnStoreChange precedent).
function dkOnStoreChange() {
  renderDuckSourceOptions();
  if (!dkIsDirty()) {
    const mix = (state.project && state.project.mix) || {};
    dkState = normalizeDucking(mix.duckingParams); // absent -> exactly DUCKING_DEFAULTS (silent)
  }
  updateDkUI();
}

// Session reset: reload from the CURRENT project's mix (absent duckingParams
// -> the silent defaults) - openProjectPath/doNew/template-install call it
// next to acbResetSession (the sessions are session-local to the old project).
function dkResetSession() {
  const mix = (state.project && state.project.mix) || {};
  dkState = normalizeDucking(mix.duckingParams);
  renderDuckSourceOptions();
  updateDkUI();
}

function wireDuckingEditor() {
  if (!$('dk-card')) return; // the card ships with the Studio panel; guard
  dkResetSession(); // load from the project mix + first paint
  $('dk-enabled').addEventListener('change', e => { dkState.enabled = e.target.checked === true; updateDkUI(); });
  for (const key of DK_PARAM_KEYS) {
    for (const id of [`dk-${key}`, `dk-${key}-num`]) {
      const el = $(id);
      if (!el) continue;
      el.addEventListener('input', dkOnParamEvent);
      el.addEventListener('change', dkOnParamEvent);
    }
  }
  $('dk-source').addEventListener('change', e => { dkState.sidechainSource = e.target.value; updateDkUI(); });
  $('dk-apply').addEventListener('click', dkApplyNow);
  $('dk-reset').addEventListener('click', dkResetNow);
  $('dk-copy').addEventListener('click', () => { void dkCopyPreview(); });
  // the session follows the project lifecycle (dkResetSession) + every store
  // change + locale switches (the t()-driven DOM)
  on('change', dkOnStoreChange);
  onLocaleChange(() => { renderDuckSourceOptions(); updateDkUI(); });
}

// ---------- audio repair editor (Sprint 63B, task-111) ----------
// The Audio-Repair Presets GUI on top of the S63-A engine
// (renderer/js/audiorepair.js - READ-ONLY). DESIGN DECISIONS (documented):
//   - SURFACE (house placement): the editor rides the Studio panel's audio
//     surface as its own 🩹 Audio repair card, directly under the 🎛 Audio
//     chain card it composes WITH - composeWithAudioChain slots the repairs
//     IN FRONT of the track's chain stages (repairs are cleanup; cleanup
//     runs before tone shaping, dynamics and normalization), so the two
//     per-track audio-processing cards form one cluster; the 🎚 Ducking
//     card above stays PROJECT-level. The four preset toggles + the track
//     selector + the preview containers live in index.html; the param
//     controls are runtime-built from the REPAIR_PRESETS schemas (the
//     acbBuildParamControl precedent - the schema is the single source of
//     truth, the GUI never hand-lists a range) and ride container
//     delegation (no per-control ids).
//   - STATE: session-local (arpTrackId + arpState), the acbStages precedent
//     - editing never pushes history; 💾 Apply is the store commit
//     (setTrackProp, ONE undo step: the canonical model persists on
//     track.audioRepair). The model shape is { [presetId]: { on, ...params } }
//     - ALL four presets ride (on=false keeps the settings but drops the
//     repair out of the composition, the acb bypass-SKIP semantics), and
//     every param normalizes through the engine's normalizeRepairOptions on
//     BOTH sides of the dirty comparison, so the badge can never disagree
//     with the engine's repair policy. track.audioRepair is an unknown track
//     key: serialize() round-trips the whole project JSON and validate.js
//     repairs known track keys without pruning unknown ones, so the model
//     survives .ncproj saves exactly like the audioChains map does.
//   - PICKER: the four REPAIR_PRESET_IDS toggles in registry order; the
//     PREVIEW always composes in REPAIR_CANONICAL_ORDER (the engine's fixed
//     signal order - deClick, deHum, denoise, deEss - regardless of the UI
//     order), and the card's order line says so.
//   - PREVIEW: composeRepairChains of the selected presets - the exact
//     composed repair filter string the model builds (the GUI never
//     hand-shapes a filter string). When the track ALSO carries a saved
//     chain, the composed line shows composeWithAudioChain's full output
//     (what the track signal would run); without a chain the repair preview
//     IS the track signal and the line stays hidden.
//   - APPLY (ONE undo step): composeWithAudioChain verifies the composite +
//     collects the warnings (toast verbatim, the S57-B stance), then
//     setTrackProp(arpTrackId, 'audioRepair', model) persists in ONE
//     history step. The session reloads from the store afterwards (the
//     acbSaveChain stance - what the user sees is what will export).
//   - INTEGRATION SEAM (documented loudly, S61-B/S62-B carrier precedent):
//     exportJobs carries the applied repair state on EVERY job's settings -
//     audioRepairs ({ trackId: canonical model } for every track with at
//     least one enabled repair) + audioRepairFilters ({ trackId: the
//     composeRepairChains repair half } - the string that slots IN FRONT of
//     the chain splice; repairs + ',' + chainToFilters(chain) is EXACTLY
//     composeWithAudioChain's output). The READ-ONLY exporter knows nothing
//     of repairs, so the carrier keys are the app-side contract - the queue
//     restart snapshot, the CLI/batch consumers and a future exporter
//     repair-awareness read them - and exporter.js is NOT modified.
//   - RESEARCH N39: audio repair is a 2026 category - creators expect
//     one-click fix-its for sibilance, clicks, hum and noise floor instead
//     of hand-tuning EQ. The card keeps the craft honest: the denoise param
//     docs warn the noise floor must sit near the TRUE floor, and adeclick
//     only targets narrow impulses (documented engine limitations).
let arpTrackId = null; // the track the editor is editing (session-local)
let arpState = null;   // { [presetId]: { on, ...params } } (session-local)

// Localized labels for the engine's data records (the ACB_*_KEYS literal-key
// map precedent - audiorepair.js stays i18n-free by contract; a miss falls
// back to the raw key, never a crash). The preset NAMES ride the static
// data-i18n spans in index.html; the param + enum labels resolve HERE at
// render time because the param controls are runtime-built.
const ARP_PARAM_LABEL_KEYS = {
  'deEss.intensity': 'arp.param.deEss.intensity',
  'deEss.maxReductionDb': 'arp.param.deEss.maxReductionDb',
  'deEss.frequency': 'arp.param.deEss.frequency',
  'deClick.intensity': 'arp.param.deClick.intensity',
  'deClick.window': 'arp.param.deClick.window',
  'deClick.overlap': 'arp.param.deClick.overlap',
  'deClick.arorder': 'arp.param.deClick.arorder',
  'deClick.burst': 'arp.param.deClick.burst',
  'deHum.freq': 'arp.param.deHum.freq',
  'deHum.depthDb': 'arp.param.deHum.depthDb',
  'deHum.q': 'arp.param.deHum.q',
  'deHum.harmonics': 'arp.param.deHum.harmonics',
  'denoise.noiseFloorDb': 'arp.param.denoise.noiseFloorDb',
  'denoise.reductionDb': 'arp.param.denoise.reductionDb',
  'denoise.trackNoise': 'arp.param.denoise.trackNoise',
  'denoise.noiseType': 'arp.param.denoise.noiseType'
};
const ARP_ENUM_VALUE_KEYS = {
  '50': 'arp.freq.50', '60': 'arp.freq.60',
  white: 'arp.enum.white', vinyl: 'arp.enum.vinyl', shellac: 'arp.enum.shellac'
};

const arpTracks = () => ((state.project && state.project.tracks) || []);

// ---- model helpers (the engine's normalizeRepairOptions owns the repair
// policy; the editor never hand-clamps a param into the schema range) ----

// One canonical model entry: { on, ...normalized schema params }. The entry
// may be absent (fresh track), junk (hand-edited file) or canonical (an
// earlier Apply); normalizeRepairOptions repairs every param value, and the
// 'on' flag is stripped BEFORE normalizing so it never reads as an unknown
// param. Key order is deterministic: on first, then the schema order.
function arpEntry(presetId, entry) {
  const src = (entry !== null && typeof entry === 'object' && !Array.isArray(entry)) ? entry : {};
  const on = src.on === true;
  const rest = { ...src };
  delete rest.on;
  const { params } = normalizeRepairOptions(presetId, rest);
  return { on, ...params };
}

// The full canonical editor model (ALL four presets ride; on=false keeps the
// settings). Both the dirty comparison and the Apply write go through this,
// so the indicator can never disagree with what Apply persists.
function arpModelFromState() {
  const model = {};
  for (const id of REPAIR_PRESET_IDS) model[id] = arpEntry(id, arpState ? arpState[id] : null);
  return model;
}

// The canonical model of a PERSISTED track.audioRepair (absent/junk -> all
// off at the schema defaults - the silent repair path).
function arpCanonicalModel(saved) {
  const model = {};
  for (const id of REPAIR_PRESET_IDS) {
    model[id] = arpEntry(id, (saved !== null && typeof saved === 'object' && !Array.isArray(saved)) ? saved[id] : null);
  }
  return model;
}

function arpTrackModel(trackId) {
  const track = trackId ? getTrack(trackId) : null;
  return arpCanonicalModel(track ? track.audioRepair : null);
}

// Canonical unsaved-edits comparison (the acbDirtyJson / dkIsDirty stance):
// both sides ride normalizeRepairOptions, so the badge can never disagree
// with the engine's repair policy.
function arpIsDirty() {
  if (!arpTrackId) return false;
  return JSON.stringify(arpModelFromState()) !== JSON.stringify(arpTrackModel(arpTrackId));
}

// The enabled preset ids in CANONICAL order (the engine re-sorts anyway -
// passing the canonical order keeps the opts map tidy) + their params for
// composeRepairChains/composeWithAudioChain ('on' stripped - it describes
// nothing the filter contains).
function arpComposeInputs(model) {
  const ids = REPAIR_CANONICAL_ORDER.filter(id => model[id] && model[id].on === true);
  const opts = {};
  for (const id of ids) {
    const { on, ...params } = model[id];
    opts[id] = params;
  }
  return { ids, opts };
}

// Tracks whose PERSISTED repair model carries at least one enabled repair
// (the export summary + the job carrier read this - the editor state rides
// through Apply first, the acb/dk stance).
function arpAppliedTrackCount() {
  let n = 0;
  for (const tr of arpTracks()) {
    const model = arpTrackModel(tr.id);
    if (REPAIR_CANONICAL_ORDER.some(id => model[id].on)) n++;
  }
  return n;
}

// The export-job carrier: { repairs, filters } keyed by track id for every
// track whose PERSISTED repair model enables at least one repair, or null
// when no track qualifies (the carrier keys stay absent - the legacy
// byte-stability contract). filters = composeRepairChains of the model's
// enabled presets (the repair half that slots in front of the chain splice;
// see the exportJobs comment for the composeWithAudioChain identity).
function repairExportCarriers() {
  const repairs = {};
  const filters = {};
  for (const tr of arpTracks()) {
    const model = arpTrackModel(tr.id);
    const { ids, opts } = arpComposeInputs(model);
    if (!ids.length) continue;
    repairs[tr.id] = model;
    filters[tr.id] = composeRepairChains(ids, opts).filter;
  }
  return Object.keys(repairs).length ? { repairs, filters } : null;
}

// ---- rendering ----
function arpDefaultTrackId() {
  const tracks = arpTracks();
  const audio = tracks.find(tr => tr.kind === 'audio'); // an audio track first (the acb precedent)
  return (audio || tracks[0] || { id: null }).id;
}
function arpLoadState(trackId) {
  arpState = arpTrackModel(trackId); // canonical: all four presets, junk repaired
}

function renderArpTrackOptions() {
  const sel = $('arp-track');
  if (!sel) return;
  sel.innerHTML = '';
  const tracks = arpTracks();
  if (!tracks.length) {
    const o = document.createElement('option');
    o.value = '';
    o.textContent = t('arp.track.none');
    sel.appendChild(o);
    return;
  }
  for (const tr of tracks) {
    const o = document.createElement('option');
    o.value = tr.id;
    const icon = tr.kind === 'audio' ? '🎧' : '🎬'; // timeline.js chip parity (the acb precedent)
    const model = arpTrackModel(tr.id);
    const repaired = REPAIR_CANONICAL_ORDER.some(id => model[id].on);
    o.textContent = `${icon} ${tr.name}${repaired ? ' · ' + t('arp.track.hasrepair') : ''}`;
    sel.appendChild(o);
  }
  sel.value = arpTrackId && tracks.some(tr => tr.id === arpTrackId) ? arpTrackId : (tracks[0] || { id: '' }).id;
}

// Schema-derived param control (the acbBuildParamControl precedent): number
// -> range + number pair (acbParamStep slider steps, schema min/max); boolean
// -> checkbox; enum -> select (numeric enums canonicalize on change). The
// runtime rows carry data-preset/data-pkey and ride container delegation -
// no per-control ids (the acb stage-row contract).
function arpBuildParamControl(presetId, pkey, spec, value) {
  const wrap = document.createElement('div');
  wrap.className = 'arp-param';
  const label = ARP_PARAM_LABEL_KEYS[presetId + '.' + pkey] ? t(ARP_PARAM_LABEL_KEYS[presetId + '.' + pkey]) : pkey;
  if (spec.type === 'boolean') {
    const lab = document.createElement('label');
    lab.className = 'chk';
    const inp = document.createElement('input');
    inp.type = 'checkbox';
    inp.dataset.preset = presetId;
    inp.dataset.pkey = pkey;
    inp.checked = value === true;
    const txt = document.createElement('span');
    txt.textContent = label;
    lab.append(inp, txt);
    wrap.appendChild(lab);
    return wrap;
  }
  const labEl = document.createElement('span');
  labEl.className = 'arp-param-label';
  labEl.textContent = spec.unit ? `${label} (${spec.unit})` : label;
  wrap.appendChild(labEl);
  // S43 (task-82) a11y: the visible label is a bare span (layout), so the
  // controls themselves carry the accessible name - otherwise the enum select
  // and the range/number pair announce as unnamed controls.
  const paramName = labEl.textContent;
  if (spec.type === 'enum') {
    const sel = document.createElement('select');
    sel.dataset.preset = presetId;
    sel.dataset.pkey = pkey;
    sel.setAttribute('aria-label', paramName);
    for (const v of spec.enum) {
      const o = document.createElement('option');
      o.value = String(v);
      o.textContent = ARP_ENUM_VALUE_KEYS[String(v)] ? t(ARP_ENUM_VALUE_KEYS[String(v)]) : String(v);
      sel.appendChild(o);
    }
    sel.value = String(value);
    wrap.appendChild(sel);
    return wrap;
  }
  // number: range slider + number input, schema range + derived step
  // (acbParamStep - the S40-B pure helper; every schema default representable)
  const step = acbParamStep(spec);
  const num = Number.isFinite(Number(value)) ? Number(value) : spec.default;
  const range = document.createElement('input');
  range.type = 'range';
  range.dataset.preset = presetId;
  range.dataset.pkey = pkey;
  range.setAttribute('aria-label', paramName);
  range.min = String(spec.min);
  range.max = String(spec.max);
  range.step = String(step);
  range.value = String(clamp(num, spec.min, spec.max));
  const numInp = document.createElement('input');
  numInp.type = 'number';
  numInp.dataset.preset = presetId;
  numInp.dataset.pkey = pkey;
  numInp.setAttribute('aria-label', paramName);
  numInp.min = String(spec.min);
  numInp.max = String(spec.max);
  numInp.step = String(step);
  numInp.value = String(num);
  wrap.append(range, numInp);
  return wrap;
}

// Picker state -> DOM: the four toggles + their schema param rows (off rows
// dim - the bypass-SKIP semantics: settings stay, the repair drops out of
// the composition), then the live half (badge + Apply gate + preview).
function renderArpRows() {
  for (const id of REPAIR_PRESET_IDS) {
    const row = document.getElementById('arp-row-' + id);
    const pick = document.getElementById('arp-pick-' + id);
    const host = document.getElementById('arp-params-' + id);
    if (!row || !pick || !host) continue;
    const entry = arpState[id] || { on: false };
    pick.checked = entry.on === true;
    row.classList.toggle('off', entry.on !== true);
    host.innerHTML = '';
    const schema = REPAIR_PRESETS[id].params;
    for (const [pkey, spec] of Object.entries(schema)) {
      host.appendChild(arpBuildParamControl(id, pkey, spec, entry[pkey]));
    }
  }
}

// LIVE FILTER-STRING PREVIEW: composeRepairChains of the SELECTED presets -
// the exact composed repair filter the model builds (canonical order; the
// engine repairs junk silently). The composed line shows
// composeWithAudioChain's full output while the track ALSO carries a saved
// chain (what the track signal would run); without a chain the repair
// preview IS the track signal and the line stays hidden.
function renderArpPreview() {
  const el = $('arp-preview');
  if (!el) return;
  const model = arpModelFromState();
  const { ids, opts } = arpComposeInputs(model);
  const { filter } = composeRepairChains(ids, opts);
  el.textContent = filter || t('arp.preview.empty');
  el.classList.toggle('acb-preview-empty', !filter);
  const comp = $('arp-composed');
  if (!comp) return;
  const chain = arpTrackId ? getTrackAudioChain(arpTrackId) : null;
  if (chain) {
    const full = composeWithAudioChain(chain, ids, opts);
    comp.textContent = full.filter ? t('arp.composed.line', { filter: full.filter }) : '';
    comp.classList.toggle('hidden', !full.filter);
  } else {
    comp.textContent = '';
    comp.classList.add('hidden');
  }
}

function updateArpLive() {
  const dirty = arpIsDirty();
  const badge = $('arp-dirty');
  if (badge) badge.classList.toggle('hidden', !dirty);
  const apply = $('arp-apply');
  if (apply) apply.disabled = !dirty || !arpTrackId; // Apply stays disabled while clean (the acb Save stance)
  renderArpPreview();
  updateExportSummary();
}

function renderArpAll() {
  renderArpTrackOptions();
  renderArpRows();
  updateArpLive();
}

// ---- actions ----
// Project lifecycle: the session is local to the old project (the
// acbResetSession/dkResetSession precedent).
function arpResetSession() {
  arpTrackId = arpDefaultTrackId();
  arpLoadState(arpTrackId);
  renderArpAll();
}

// Every store change: the selector refreshes (names/kinds/repair badges), the
// selection falls back when its track vanished, and the editor follows the
// store ONLY while it holds no unsaved edits (the acbOnStoreChange
// precedent - undo after an Apply surfaces as "unsaved" until re-applied).
function arpOnStoreChange() {
  if (arpTrackId && !getTrack(arpTrackId)) arpTrackId = null; // removed under us
  if (!arpTrackId) arpTrackId = arpDefaultTrackId();
  if (!arpIsDirty()) arpLoadState(arpTrackId);
  renderArpAll();
}

// 💾 Apply: composeWithAudioChain verifies the composite (the repairs slot
// IN FRONT of the track's chain stages) and collects the warnings;
// setTrackProp persists the canonical model on track.audioRepair as ONE undo
// step (the store pushes history once + emits 'change'). The session reloads
// from the store afterwards - what the user sees is what will export (the
// acbSaveChain stance). Engine warnings toast verbatim (the S57-B stance).
function arpApplyNow() {
  if (!arpTrackId) return;
  const model = arpModelFromState();
  const { ids, opts } = arpComposeInputs(model);
  const composed = composeWithAudioChain(getTrackAudioChain(arpTrackId), ids, opts);
  setTrackProp(arpTrackId, 'audioRepair', model); // ONE undo step
  arpLoadState(arpTrackId); // reflect the store (canonical shape)
  renderArpAll();
  toast(ids.length
    ? t('arp.applied', { track: acbTrackName(arpTrackId), n: ids.length })
    : t('arp.applied.off', { track: acbTrackName(arpTrackId) }), 'good', 4200);
  for (const w of composed.warnings) toast(w, 'warn', 6500);
}

// ↺ Reset: an ACTION control (the acb preset / dk reset semantics) - every
// repair off + params at the schema defaults (repairPresetParams hands over
// the engine's fresh mutable copies). Apply persists them. (Unlike ducking,
// the repair defaults are ALL OFF: an untouched card composes nothing - the
// byte-stability stance.)
function arpResetNow() {
  for (const id of REPAIR_PRESET_IDS) {
    arpState[id] = { on: false, ...repairPresetParams(id) };
  }
  renderArpAll();
  toast(t('arp.reset.done'), 'info', 3200);
}

// Copy: the preview is selectable CSS; the button tries the clipboard API
// first (Electron renderer), then falls back to select-the-text + Ctrl+C
// (the acbCopyPreview pattern).
async function arpCopyPreview() {
  const el = $('arp-preview');
  if (!el) return;
  const text = el.textContent;
  if (!text || text === t('arp.preview.empty')) return;
  try {
    await navigator.clipboard.writeText(text);
    toast(t('acb.copied'), 'good', 2200);
  } catch (e) {
    try {
      const range = document.createRange();
      range.selectNodeContents(el);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      toast(t('acb.copy.select'), 'info', 3200);
    } catch (e2) {
      toast(t('acb.copy.fail'), 'warn');
    }
  }
}

// Param controls: 'input' syncs the sibling control WITHOUT a re-render of
// both inputs (keeps focus/selection while typing) and stores the raw value
// - the preview + dirty comparison repair through normalizeRepairOptions;
// 'change' clamps into the schema range in place (the acbOnStageEvent
// number-param precedent). Numeric enums canonicalize to numbers on change
// (the house numeric-string precedent; the engine accepts both anyway).
function arpOnParamEvent(e) {
  const el = e.target;
  const presetId = el.dataset ? el.dataset.preset : undefined;
  const pkey = el.dataset ? el.dataset.pkey : undefined;
  if (!presetId || !pkey || !Object.hasOwn(REPAIR_PRESETS, presetId) || !arpState[presetId]) return;
  const spec = REPAIR_PRESETS[presetId].params[pkey];
  if (!spec) return;
  if (spec.type === 'boolean') {
    if (e.type === 'change') { arpState[presetId][pkey] = el.checked === true; updateArpLive(); }
    return;
  }
  if (spec.type === 'enum') {
    if (e.type !== 'change') return;
    let v = el.value;
    if (spec.enum.includes(Number(v))) v = Number(v); // numeric enum (deHum freq 50|60)
    if (!spec.enum.includes(v)) return;
    arpState[presetId][pkey] = v;
    updateArpLive();
    return;
  }
  // number params: raw values never corrupt anything - the preview + dirty
  // comparison repair through normalizeRepairOptions, and Apply persists the
  // canonical (clamped) model.
  if (e.type === 'input') {
    const v = parseFloat(el.value);
    if (!Number.isFinite(v)) return;
    arpState[presetId][pkey] = v;
    const sib = el.parentElement.querySelector(el.type === 'range' ? 'input[type=number]' : 'input[type=range]');
    if (sib) sib.value = String(clamp(v, spec.min, spec.max));
    updateArpLive();
    return;
  }
  if (e.type === 'change') {
    const v = parseFloat(el.value);
    if (!Number.isFinite(v)) return;
    const c = clamp(v, spec.min, spec.max);
    arpState[presetId][pkey] = c;
    for (const s of el.parentElement.querySelectorAll('input[type=range], input[type=number]')) s.value = String(c);
    updateArpLive();
  }
}

function wireAudioRepair() {
  if (!$('arp-card')) return; // the card ships with the Studio panel; guard
  arpResetSession(); // load from the project track + first paint
  $('arp-track').addEventListener('change', e => {
    arpTrackId = e.target.value || null;
    arpLoadState(arpTrackId);
    renderArpAll();
  });
  for (const id of REPAIR_PRESET_IDS) {
    const pick = document.getElementById('arp-pick-' + id);
    if (pick) pick.addEventListener('change', e => {
      if (!arpState[id]) return;
      arpState[id].on = e.target.checked === true;
      const row = document.getElementById('arp-row-' + id);
      if (row) row.classList.toggle('off', arpState[id].on !== true);
      updateArpLive();
    });
    const host = document.getElementById('arp-params-' + id);
    if (host) {
      host.addEventListener('input', arpOnParamEvent);
      host.addEventListener('change', arpOnParamEvent);
    }
  }
  $('arp-apply').addEventListener('click', arpApplyNow);
  $('arp-reset').addEventListener('click', arpResetNow);
  $('arp-copy').addEventListener('click', () => { void arpCopyPreview(); });
  // the session follows the project lifecycle (arpResetSession) + every
  // store change + locale switches (the t()-driven DOM)
  on('change', arpOnStoreChange);
  onLocaleChange(() => { renderArpAll(); });
}

// ---------- mastering chain editor (Sprint 64B, task-112) ----------
// The Mastering Chain GUI on top of the S64-A engine
// (renderer/js/mastering.js - READ-ONLY). DESIGN DECISIONS (documented):
//   - SURFACE (house placement): the editor rides the Studio panel's audio
//     surface as its own 🎚 Mastering chain card, directly under the 🩹
//     Audio repair card - the per-track audio-processing cards (🎛 chain,
//     🩹 repair, 🎚 mastering) form one cluster; the 🎚 Ducking card above
//     stays PROJECT-level. The track selector + the preset/target selects +
//     the preview containers live in index.html; the preset options are
//     runtime-built from MASTERING_PRESET_IDS (the registry is the single
//     source of truth) and the target row composes with the S61 export
//     picker (resolveLoudTarget - the picker the export dialog carries).
//   - STATE: session-local (mstTrackId + mstPresetId + mstTargetMode), the
//     arpTrackId/arpState precedent - editing never pushes history; 💾 Apply
//     is the store commit (setTrackProp, ONE undo step: the canonical model
//     persists on track.mastering). The model shape is { presetId,
//     targetMode, target } - targetMode is 'preset' (the preset's OWN
//     target, the N40 default) or 'export' (the S61 export-dialog loudness
//     picker at apply time); target then CAPTURES the resolved target input
//     (a LOUDNESS_TARGET_IDS platform id or a { lufs, tp } object -
//     applyMasteringTarget's second-argument shape), so the composed filter
//     is reproducible from the persisted model alone. track.mastering is an
//     unknown track key: serialize() round-trips the whole project JSON and
//     validate.js repairs known track keys without pruning unknown ones, so
//     the model survives .ncproj saves exactly like the audioRepair model
//     does. Absent/junk models degrade to the default (first preset + the
//     preset's own target) - an untouched card composes nothing (the
//     byte-stability stance).
//   - PICKER: the four MASTERING_PRESET_IDS options in registry order; the
//     card's order line names the N40 workflow (EQ -> compressor -> limiter
//     -> loudness target) the registry presets stay inside.
//   - PREVIEW: masteringChainToFilters of the selected preset + target mode -
//     the composed EQ -> compressor -> limiter -> loudnorm string (the GUI
//     never hand-shapes a filter string; audiochain segments delegate to
//     audiochain.stageFilter and the loudnorm segment is byte-identical to
//     loudness.js loudnormArgs). The target line shows the RESOLVED
//     loudness.js target (label + LUFS + true peak + policy) the compose
//     lands on - the S61 picker's platform when 'export' mode is on.
//   - APPLY (ONE undo step): applyMasteringTarget composes + resolves the
//     warnings, then setTrackProp persists the canonical model in ONE
//     history step. The session reloads from the store afterwards (the
//     arpApplyNow stance - what the user sees is what will export). Engine
//     warnings toast verbatim (the S57-B stance). ↺ Clear removes the
//     applied model (also ONE undo step).
//   - INTEGRATION SEAM (documented loudly, S61-B/S62-B/S63-B carrier
//     precedent): exportJobs carries the applied mastering state on EVERY
//     job's settings - audioMastering ({ trackId: canonical model }) +
//     audioMasteringFilters ({ trackId: the composed filter string }). The
//     mastered graph's alimiter stage is OUTSIDE the S40-B stage vocabulary
//     (audiochain.normalizeChain would DROP it), so the chain CANNOT ride
//     project.audioChains - the carrier keys are the app-side contract (the
//     queue restart snapshot, the CLI/batch consumers and a future exporter
//     mastering-awareness read them) and exporter.js is NOT modified.
//   - RESEARCH N40: the documented mastering workflow - EQ > compressor >
//     limiter > loudness target - is exactly what mastering guides and the
//     2026 one-click "master" tools run; the card keeps the craft honest by
//     previewing the EXACT composed FFmpeg graph before applying.
let mstTrackId = null;        // the track the editor is applying to (session-local)
let mstPresetId = null;       // a MASTERING_PRESET_IDS id (session-local)
let mstTargetMode = 'preset'; // 'preset' | 'export' (session-local)

// Localized labels for the engine's registry records (the ACB_*_KEYS /
// ARP_PARAM_LABEL_KEYS literal-key map precedent - mastering.js stays
// i18n-free by contract; a miss falls back to the registry label, never a
// crash).
const MST_PRESET_KEYS = {
  podcastMaster: 'mst.preset.podcastMaster',
  musicMaster: 'mst.preset.musicMaster',
  voiceMaster: 'mst.preset.voiceMaster',
  broadcastMaster: 'mst.preset.broadcastMaster'
};
const mstPresetLabel = (id) => MST_PRESET_KEYS[id]
  ? t(MST_PRESET_KEYS[id])
  : (MASTERING_PRESETS[id] ? MASTERING_PRESETS[id].label : String(id));

const mstTracks = () => ((state.project && state.project.tracks) || []);

// The default canonical model (a fresh track): the first registry preset +
// the preset's own target. Frozen - every hand-over is a fresh copy.
const MST_DEFAULT_MODEL = Object.freeze({
  presetId: MASTERING_PRESET_IDS[0], targetMode: 'preset', target: null
});

// The canonical model repair (the engine's junk-tolerance stance, app side):
// presetId is a validated registry id (junk falls back to the first),
// targetMode is 'preset' | 'export', and target - only in 'export' mode -
// captures the apply-time target input (a LOUDNESS_TARGET_IDS platform id or
// a { lufs, tp } object with finite numbers; junk target drops the model back
// to 'preset' - the preset's own target applies, silently).
function mstCanonical(raw) {
  const src = (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
  const pid = typeof src.presetId === 'string' ? src.presetId.trim() : '';
  const presetId = MASTERING_PRESET_IDS.includes(pid) ? pid : MST_DEFAULT_MODEL.presetId;
  let targetMode = src.targetMode === 'export' ? 'export' : 'preset';
  let target = null;
  if (targetMode === 'export') {
    const t = src.target;
    if (typeof t === 'string' && LOUDNESS_TARGET_IDS.includes(t.trim())) target = t.trim();
    else if (t !== null && typeof t === 'object' && !Array.isArray(t)
      && Number.isFinite(Number(t.lufs)) && Number.isFinite(Number(t.tp))) {
      target = { lufs: Number(t.lufs), tp: Number(t.tp) };
    } else {
      targetMode = 'preset'; // junk target: the preset's own target applies
    }
  }
  return { presetId, targetMode, target };
}

// The persisted model of a track (absent/junk -> the default model; the
// editor always has a canonical shape to compare against).
function mstTrackModel(trackId) {
  const track = trackId ? getTrack(trackId) : null;
  const raw = track ? track.mastering : null;
  const isObj = raw !== null && typeof raw === 'object' && !Array.isArray(raw);
  return isObj ? mstCanonical(raw) : { ...MST_DEFAULT_MODEL };
}

// A track counts as APPLIED only when its persisted model is a plain object
// carrying a valid registry presetId (hand-edited junk never fabricates a
// master - the byte-stability stance the carrier keys honor).
function mstHasApplied(trackId) {
  const track = trackId ? getTrack(trackId) : null;
  const raw = track ? track.mastering : null;
  return raw !== null && typeof raw === 'object' && !Array.isArray(raw)
    && typeof raw.presetId === 'string' && MASTERING_PRESET_IDS.includes(raw.presetId.trim());
}

// The S61 export picker's target INPUT for 'export' mode: a platform id
// string, or the custom { lufs, tp } pair (resolveLoudTarget already repaired
// the inputs through targetFor - the engine owns the ranges, the GUI never
// clamps by hand).
function mstExportTargetInput() {
  if (loudPlatformId !== 'custom') return loudPlatformId;
  const rt = resolveLoudTarget();
  return { lufs: rt.lufs, tp: rt.tp };
}

// The session's canonical model (what Apply would persist / the dirty
// comparison's left side).
function mstSessionModel() {
  return mstCanonical({
    presetId: mstPresetId,
    targetMode: mstTargetMode,
    target: mstTargetMode === 'export' ? mstExportTargetInput() : null
  });
}

// Canonical unsaved-edits comparison (the acbIsDirty / arpIsDirty stance):
// both sides ride mstCanonical, so the badge can never disagree with what
// Apply persists.
function mstIsDirty() {
  if (!mstTrackId) return false;
  return JSON.stringify(mstSessionModel()) !== JSON.stringify(mstTrackModel(mstTrackId));
}

// Tracks whose PERSISTED model carries an applied master (the export summary
// + the job carrier read this - the editor state rides through Apply first,
// the acb/arp stance).
function mstAppliedTrackCount() {
  let n = 0;
  for (const tr of mstTracks()) if (mstHasApplied(tr.id)) n++;
  return n;
}

// The export-job carrier: { models, filters } keyed by track id for every
// track with an applied master, or null when no track qualifies (the carrier
// keys stay absent - the legacy byte-stability contract). filters =
// applyMasteringTarget of the canonical model (the composed
// EQ -> compressor -> limiter -> loudnorm string; see the exportJobs comment
// for why the chain cannot ride project.audioChains).
function mstExportCarriers() {
  const models = {};
  const filters = {};
  for (const tr of mstTracks()) {
    if (!mstHasApplied(tr.id)) continue;
    const model = mstTrackModel(tr.id);
    models[tr.id] = model;
    filters[tr.id] = applyMasteringTarget(model.presetId, model.targetMode === 'export' ? model.target : undefined).filter;
  }
  return Object.keys(models).length ? { models, filters } : null;
}

// ---- rendering ----
function mstDefaultTrackId() {
  const tracks = mstTracks();
  const audio = tracks.find(tr => tr.kind === 'audio'); // an audio track first (the arp precedent)
  return (audio || tracks[0] || { id: null }).id;
}
function mstLoadState(trackId) {
  const model = mstTrackModel(trackId);
  mstPresetId = model.presetId;
  mstTargetMode = model.targetMode;
}

function renderMstTrackOptions() {
  const sel = $('mst-track');
  if (!sel) return;
  sel.innerHTML = '';
  const tracks = mstTracks();
  if (!tracks.length) {
    const o = document.createElement('option');
    o.value = '';
    o.textContent = t('mst.track.none');
    sel.appendChild(o);
    return;
  }
  for (const tr of tracks) {
    const o = document.createElement('option');
    o.value = tr.id;
    const icon = tr.kind === 'audio' ? '🎧' : '🎬'; // timeline.js chip parity (the arp precedent)
    o.textContent = `${icon} ${tr.name}${mstHasApplied(tr.id) ? ' · ' + t('mst.track.hasmaster') : ''}`;
    sel.appendChild(o);
  }
  sel.value = mstTrackId && tracks.some(tr => tr.id === mstTrackId) ? mstTrackId : (tracks[0] || { id: '' }).id;
}

// The preset options come FROM the registry (the acbBuildParamControl
// single-source-of-truth precedent): MASTERING_PRESET_IDS in registry order,
// localized labels through the literal-key map.
function renderMstPresetOptions() {
  const sel = $('mst-preset');
  if (!sel) return;
  sel.innerHTML = '';
  for (const id of MASTERING_PRESET_IDS) {
    const o = document.createElement('option');
    o.value = id;
    o.textContent = mstPresetLabel(id);
    sel.appendChild(o);
  }
  sel.value = mstPresetId && MASTERING_PRESET_IDS.includes(mstPresetId) ? mstPresetId : MASTERING_PRESET_IDS[0];
}

// The target-mode options (runtime-built, the house t()-at-render pattern):
// the preset's own target or the S61 export picker's target.
function renderMstTargetOptions() {
  const sel = $('mst-target');
  if (!sel) return;
  sel.innerHTML = '';
  for (const mode of ['preset', 'export']) {
    const o = document.createElement('option');
    o.value = mode;
    o.textContent = t(mode === 'preset' ? 'mst.target.preset' : 'mst.target.export');
    sel.appendChild(o);
  }
  sel.value = mstTargetMode === 'export' ? 'export' : 'preset';
}

// LIVE FILTER-STRING PREVIEW: masteringChainToFilters of the selected preset
// + target mode - the exact composed EQ -> compressor -> limiter -> loudnorm
// string the model builds (the GUI never hand-shapes a filter string). The
// target line shows the RESOLVED loudness.js target (applyMasteringTarget's
// result) the compose lands on - the S61 picker's platform in 'export' mode.
function renderMstPreview() {
  const model = mstSessionModel();
  const targetInput = model.targetMode === 'export' ? model.target : undefined;
  const el = $('mst-preview');
  if (el) {
    const filter = masteringChainToFilters(model.presetId, { target: targetInput });
    el.textContent = filter || t('mst.preview.empty');
    el.classList.toggle('acb-preview-empty', !filter);
  }
  const sum = $('mst-target-sum');
  if (sum) {
    const res = applyMasteringTarget(model.presetId, targetInput);
    const tg = res.target;
    sum.textContent = t('mst.target.sum', {
      label: loudPlatformLabel(tg.platform, tg.label),
      lufs: loudDb(tg.lufs), tp: loudDb(tg.tp), policy: loudPolicyLabel(tg.policy)
    });
  }
}

function updateMstLive() {
  const dirty = mstIsDirty();
  const badge = $('mst-dirty');
  if (badge) badge.classList.toggle('hidden', !dirty);
  const apply = $('mst-apply');
  if (apply) apply.disabled = !dirty || !mstTrackId; // Apply stays disabled while clean (the acb Save stance)
  const clear = $('mst-clear');
  if (clear) clear.disabled = !mstTrackId || !mstHasApplied(mstTrackId);
  renderMstPreview();
  updateExportSummary();
}

function renderMstAll() {
  renderMstTrackOptions();
  renderMstPresetOptions();
  renderMstTargetOptions();
  updateMstLive();
}

// ---- actions ----
// Project lifecycle: the session is local to the old project (the
// arpResetSession/dkResetSession precedent).
function mstResetSession() {
  mstTrackId = mstDefaultTrackId();
  mstLoadState(mstTrackId);
  renderMstAll();
}

// Every store change: the selector refreshes (names/kinds/master badges), the
// selection falls back when its track vanished, and the editor follows the
// store ONLY while it holds no unsaved edits (the arpOnStoreChange precedent
// - undo after an Apply surfaces as "unsaved" until re-applied).
function mstOnStoreChange() {
  if (mstTrackId && !getTrack(mstTrackId)) mstTrackId = null; // removed under us
  if (!mstTrackId) mstTrackId = mstDefaultTrackId();
  if (!mstIsDirty()) mstLoadState(mstTrackId);
  renderMstAll();
}

// 💾 Apply mastering: applyMasteringTarget composes the preset with the
// loudness target (the S61 picker's input in 'export' mode, the preset's OWN
// target otherwise) and carries the warnings in the result; setTrackProp
// persists the canonical model on track.mastering as ONE undo step (the
// store pushes history once + emits 'change'). The session reloads from the
// store afterwards - what the user sees is what will export (the
// arpApplyNow stance). Engine warnings toast verbatim (the S57-B stance).
function mstApplyNow() {
  if (!mstTrackId) return;
  const model = mstSessionModel();
  const res = applyMasteringTarget(model.presetId, model.targetMode === 'export' ? model.target : undefined);
  setTrackProp(mstTrackId, 'mastering', model); // ONE undo step
  mstLoadState(mstTrackId); // reflect the store (canonical shape)
  renderMstAll();
  toast(t('mst.applied', {
    track: acbTrackName(mstTrackId),
    preset: mstPresetLabel(model.presetId),
    lufs: loudDb(res.target.lufs)
  }), 'good', 4200);
  for (const w of res.warnings) toast(w, 'warn', 6500);
}

// ↺ Clear: removes the applied master from the track (ONE undo step; absent
// model -> no-op toast, the acbClearChain stance).
function mstClearNow() {
  if (!mstTrackId || !mstHasApplied(mstTrackId)) { toast(t('acb.noop'), 'info'); return; }
  setTrackProp(mstTrackId, 'mastering', null); // ONE undo step
  mstLoadState(mstTrackId);
  renderMstAll();
  toast(t('mst.cleared', { track: acbTrackName(mstTrackId) }), 'good');
}

// Copy: the preview is selectable CSS; the button tries the clipboard API
// first (Electron renderer), then falls back to select-the-text + Ctrl+C
// (the arpCopyPreview pattern).
async function mstCopyPreview() {
  const el = $('mst-preview');
  if (!el) return;
  const text = el.textContent;
  if (!text || text === t('mst.preview.empty')) return;
  try {
    await navigator.clipboard.writeText(text);
    toast(t('acb.copied'), 'good', 2200);
  } catch (e) {
    try {
      const range = document.createRange();
      range.selectNodeContents(el);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      toast(t('acb.copy.select'), 'info', 3200);
    } catch (e2) {
      toast(t('acb.copy.fail'), 'warn');
    }
  }
}

function wireMasteringChain() {
  if (!$('mst-card')) return; // the card ships with the Studio panel; guard
  mstResetSession(); // load from the project track + first paint
  $('mst-track').addEventListener('change', e => {
    mstTrackId = e.target.value || null;
    mstLoadState(mstTrackId);
    renderMstAll();
  });
  $('mst-preset').addEventListener('change', e => {
    const v = e.target.value;
    if (!MASTERING_PRESET_IDS.includes(v)) return;
    mstPresetId = v;
    updateMstLive();
  });
  $('mst-target').addEventListener('change', e => {
    mstTargetMode = e.target.value === 'export' ? 'export' : 'preset';
    updateMstLive();
  });
  $('mst-apply').addEventListener('click', mstApplyNow);
  $('mst-clear').addEventListener('click', mstClearNow);
  $('mst-copy').addEventListener('click', () => { void mstCopyPreview(); });
  // the session follows the project lifecycle (mstResetSession) + every
  // store change + locale switches (the t()-driven DOM)
  on('change', mstOnStoreChange);
  onLocaleChange(() => { renderMstAll(); });
}

// ---------- audio meter (Sprint 65B, task-113) ----------
// The Audio Metering GUI on top of the S65-A engine (renderer/js/metering.js
// - READ-ONLY). DESIGN DECISIONS (documented):
//   - SURFACE (house placement): the meter rides the Studio panel's audio
//     surface as its own 📊 Audio meter card, directly under the 🎚
//     Mastering chain card - the audio surface reads Sound -> Ducking ->
//     chain -> repair -> mastering -> METER: every card above shapes the
//     mix, this one measures it (the measurement capstone). The house's two
//     candidates were this or the transport bar; the Studio card wins
//     because the meter needs the kind picker + the bars + the contract
//     line + the source line, and the transport bar is a playback strip.
//   - CONTRACT: the bars + readouts render readMeter(kind, text) over the
//     session measure text - { kind, lufs, peak, rms }, every value
//     number|null. NULL NEVER MEANS ZERO: a null field renders as a muted
//     dash + an empty bar. The LUFS row is ebur128-only BY CONTRACT
//     (astats/volumedetect measure raw dBFS, no K-weighting - the engine
//     never fakes a LUFS, so those kinds render a muted LUFS row + the
//     documented note); the RMS row carries the per-kind note too
//     (volumedetect's mean_volume is a time-averaged RMS-like surrogate,
//     ebur128 has no RMS at all). Display scales (the GUI's own - the
//     engine values stay plain numbers everywhere): LUFS bar -40..-5 (the
//     loudness.js product range), peak bar -60..0 dBFS (the conventional
//     meter scale); out-of-range readings clamp to the bar ends while the
//     numeric readout keeps the exact value.
//   - KIND: the picker offers METER_KINDS in registry order (runtime-built
//     - the registry is the single source of truth, the acb precedent);
//     the contract line shows meterArgs(kind, source) - the exact FFmpeg
//     argv a future measure IPC would splice (the GUI NEVER runs a
//     process; the line is copyable so the user can run it and feed the
//     stderr back through the ingest seam).
//   - FEED SEAM (documented loudly - main.js/preload.js are OUT of this
//     sprint's write scope): main.js has NO generic ffmpeg-analysis IPC -
//     media:silences / media:scenes / media:colorstats are filter-specific
//     handlers with pre-parsed results (the S61-B measure seam found the
//     same), so the meter ships with its OWN ?dev=1 ingest hook
//     (ingestMeterReading(text, source?), the ingestLoudnessMeasure
//     precedent). A dedicated meter IPC would (a) run meterArgs(kind, src)
//     via runProcess (the media:silences pattern), (b) return the raw
//     stderr and (c) feed this same hook. The S61-B loudness-measure text
//     (ingestLoudnessMeasure) is the SAME ebur128 stderr a future measure
//     IPC runs - the two hooks stay independent surfaces (a self-contained
//     diff); feed both when both readouts should show.
//   - STATE: session-local (metKind + metText + metSource), NOT project
//     state - the measurement describes a captured file, not the project
//     (the loudMeasureText precedent: no project-lifecycle reset, no store
//     subscription, nothing persisted).
let metKind = METER_KINDS[0];   // the selected measure kind (session-local)
let metText = null;             // the raw FFmpeg measure text (the dev ingest hook feeds it)
let metSource = null;           // the display label for what the reading was captured from

// Display scales (documented above): the LUFS bar rides the loudness.js
// product range, the peak bar the conventional -60..0 dBFS meter scale.
const MET_LUFS_SCALE = Object.freeze({ min: -40, max: -5 });
const MET_PEAK_SCALE = Object.freeze({ min: -60, max: 0 });

// Literal key map (the i18n.test t() scan reads literal keys only - the
// LOUD_PLATFORM_KEYS precedent): registry kind -> catalog key. A kind
// outside the map can only arrive through junk input the picker never
// sends; it falls back to the first registry kind's label.
const MET_KIND_KEYS = Object.freeze({
  ebur128: 'met.kind.ebur128', astats: 'met.kind.astats',
  volumedetect: 'met.kind.volumedetect'
});
const metKindLabel = (kind) => t(MET_KIND_KEYS[kind] || MET_KIND_KEYS.ebur128);

// The readout formatting: typographic-minus dB (the loudDb house style) +
// the null dash. A null/non-finite value is NEVER a zero reading.
const metDash = '—';
function metDbText(n) {
  if (!Number.isFinite(n)) return metDash;
  return (n < 0 ? '−' + Math.abs(n) : String(n));
}
// Bar fill % for a reading over a scale (clamped; null -> 0).
function metBarPct(value, scale) {
  if (!Number.isFinite(value)) return 0;
  const span = scale.max - scale.min;
  const clamped = Math.min(scale.max, Math.max(scale.min, value));
  return Math.round(((clamped - scale.min) / span) * 1000) / 10;
}

// One meter row: the numeric readout + the bar fill + the muted state (the
// null-handling contract - a missing reading dims the row, never zeroes it).
function metSetRow(rowId, valId, fillId, value, scale, unit) {
  const row = $(rowId), val = $(valId), fill = $(fillId);
  if (!row || !val || !fill) return;
  const has = Number.isFinite(value);
  val.textContent = has ? `${metDbText(value)} ${unit}` : metDash;
  fill.style.width = (has ? metBarPct(value, scale) : 0) + '%';
  row.classList.toggle('met-off', !has);
}

// The kind picker: runtime-built from the frozen registry (built once per
// app session - the renderLoudChips precedent).
function renderMetKindOptions() {
  const sel = $('met-kind');
  if (!sel || sel.childElementCount) return;
  for (const kind of METER_KINDS) {
    const o = document.createElement('option');
    o.value = kind;
    o.textContent = metKindLabel(kind);
    sel.appendChild(o);
  }
  sel.value = metKind;
}

// Session state -> DOM: the three readout rows over readMeter's contract,
// the per-kind notes, the source line and the measure contract. The notes
// ride the engine's documented unit split (met.note.nolufs for the raw-dBFS
// kinds, met.note.rms.* for the RMS surrogates).
function renderMeterUI() {
  renderMetKindOptions();
  const sel = $('met-kind');
  if (sel && sel.value !== metKind) sel.value = metKind;
  const reading = metText !== null ? readMeter(metKind, metText) : null;
  metSetRow('met-lufs-row', 'met-lufs-val', 'met-lufs-fill',
    reading ? reading.lufs : null, MET_LUFS_SCALE, 'LUFS');
  metSetRow('met-peak-row', 'met-peak-val', 'met-peak-fill',
    reading ? reading.peak : null, MET_PEAK_SCALE, 'dBFS');
  const rmsRow = $('met-rms-row');
  const rmsVal = $('met-rms-val');
  const rmsNote = $('met-rms-note');
  const hasRms = !!(reading && Number.isFinite(reading.rms));
  if (rmsVal) rmsVal.textContent = hasRms ? `${metDbText(reading.rms)} dBFS` : metDash;
  if (rmsRow) rmsRow.classList.toggle('met-off', !hasRms);
  if (rmsNote) {
    rmsNote.textContent = reading && metKind === 'ebur128' ? t('met.note.rms.ebur128')
      : (reading && metKind === 'volumedetect' ? t('met.note.rms.volumedetect') : '');
  }
  const lufsNote = $('met-lufs-note');
  if (lufsNote) {
    lufsNote.classList.toggle('hidden',
      !(reading && reading.lufs === null && metKind !== 'ebur128'));
  }
  const src = $('met-source');
  if (src) src.textContent = metSource ? t('met.source.line', { source: metSource }) : '';
  const contract = $('met-contract');
  if (contract) {
    // meterArgs shapes the argv (the GUI never hand-shapes a command); the
    // source placeholder keeps the line runnable-looking without a capture.
    contract.textContent = `ffmpeg ${meterArgs(metKind, metSource || '<source>').join(' ')}`;
  }
}

// ↺ Clear: drops the session reading (the kind selection stays - it is a UI
// preference, not a reading; already empty -> the acb.noop stance).
function metClearNow() {
  if (metText === null && metSource === null) { toast(t('acb.noop'), 'info'); return; }
  metText = null;
  metSource = null;
  renderMeterUI();
  toast(t('met.cleared'), 'info', 2600);
}

// Copy: the contract is selectable CSS; the button tries the clipboard API
// first (Electron renderer), then falls back to select-the-text + Ctrl+C
// (the mstCopyPreview pattern).
async function metCopyContract() {
  const el = $('met-contract');
  if (!el) return;
  const text = el.textContent;
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    toast(t('acb.copied'), 'good', 2200);
  } catch (e) {
    try {
      const range = document.createRange();
      range.selectNodeContents(el);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      toast(t('acb.copy.select'), 'info', 3200);
    } catch (e2) {
      toast(t('acb.copy.fail'), 'warn');
    }
  }
}

// ?dev=1 ingest seam (THE documented feed): feed raw FFmpeg measure output
// (the stderr of meterArgs(kind, src) - ebur128 / astats / volumedetect)
// and the meter renders the reading immediately; source is an optional
// display label for what the reading was captured from (a media name, an
// export path...). Returns true when the session now carries a reading.
// A dedicated meter IPC (main.js/preload.js - out of this sprint's write
// scope) will feed the same hook: it runs meterArgs over runProcess (the
// media:silences pattern) and hands the raw stderr here.
function ingestMeterReading(text, source) {
  metText = (typeof text === 'string' && text.trim() !== '') ? text : null;
  metSource = (typeof source === 'string' && source.trim() !== '') ? source.trim() : null;
  renderMeterUI();
  return metText !== null;
}

// The kind setter (registry-validated - the dev hook and the select ride
// the same path; junk leaves the state untouched).
function setMeterKind(kind) {
  if (typeof kind !== 'string' || !METER_KINDS.includes(kind)) return false;
  metKind = kind;
  renderMeterUI();
  return true;
}

function wireAudioMeter() {
  if (!$('met-card')) return; // the card ships with the Studio panel; guard
  renderMetKindOptions();
  $('met-kind').addEventListener('change', e => { setMeterKind(e.target.value); });
  $('met-clear').addEventListener('click', metClearNow);
  $('met-copy').addEventListener('click', () => { void metCopyContract(); });
  // the session is feed-driven (NO store subscription - it is not project
  // state, the loudMeasureText precedent) + locale switches (the
  // t()-driven DOM)
  onLocaleChange(() => { renderMeterUI(); });
  renderMeterUI();
}

// ---------- auto cut (silence / dead air removal) ----------
// Sprint 29B (task-64): Auto Cut Review Flow. The dialog is a two-pane review
// surface on top of the S29-A engine:
//   - the review list renders reviewAutoCutPlan(acFullPlan).items - the
//     engine's review model is display + selection - one row per planned cut
//     (position mm:ss click-to-jump, duration, removedSec, keep/skip toggle);
//   - REJECT FLOW: skipping a cut removes the detected silence(s) intersecting
//     its SOURCE region from the dialog's WORKING silencesByMedia map and
//     re-runs planAutoCut - the APPLIED plan (acAppliedPlan) is re-derived
//     from the ACCEPTED silences, so ops/shifts/removedSec recompute on every
//     re-plan. The base detections (acBaseSilences) stay intact: re-accepting
//     a cut restores its silence and the re-plan is fully reversible.
//   - 🛡 protect-this-pause writes a per-media protected pause (store API, one
//     history step) for the media under the playhead; the engine never cuts
//     through it (planAutoCut expands each region by padSec and skips
//     overlapping silences), so both plans are re-derived on protect/remove.
//   - sensitivity preset chips seed the two slider controls - an explicit
//     slider edit always wins (the CLI's flag > preset > default precedence).
let acRunId = 0;
let acDebounce = null;
// Fixed ±0.5s protect window around the playhead (documented; not adjustable
// this sprint - the engine already expands the stored region by padSec on both
// sides, so the protected area is wider than the marked pause).
const AC_PROTECT_WINDOW_SEC = 0.5;
// Review-session state (dialog-visit scope; rebuilt per analysis run).
let acReview = null;        // reviewAutoCutPlan state for acFullPlan {items, summary}
let acFullPlan = null;      // planAutoCut over ALL base detections (review-list source)
let acAppliedPlan = null;   // plan re-derived from the ACCEPTED silences (apply source)
let acSkipped = new Map();  // "clipId@inPoint" -> { mediaId, start, end } source region
let acBaseSilences = null;  // per-media copy of the detections at analysis time
let acLastProtectMediaId;   // sentinel: the media the protect list last rendered for
// Sensitivity preset chips (AUTOCUT_PRESETS ids -> dialog chip element ids).
const AC_PRESET_CHIP_IDS = {
  talkinghead: 'ac-preset-talkinghead',
  vlog: 'ac-preset-vlog',
  podcast: 'ac-preset-podcast'
};

function autoCutTargets() {
  const out = [];
  for (const t of state.project.tracks) {
    if (t.kind !== 'video') continue;
    for (const c of t.clips) {
      const m = getMedia(c.mediaId);
      if (m && m.path && m.kind !== 'image') out.push({ clip: c, media: m });
    }
  }
  return out;
}

function autoCutOpts() {
  return {
    thresholdDb: parseFloat($('ac-threshold').value),
    minSilenceSec: parseFloat($('ac-min').value),
    padSec: state.autoCut.padSec,
    maxCutSec: state.autoCut.maxCutSec,
    minClipSec: AUTO_CUT_DEFAULTS.minClipSec
  };
}

// "0.5s" / "0.35s": the min-silence slider steps 0.05 (S29B) so the talkinghead
// preset's 0.35 is representable; one decimal unless a second is needed
// (epsilon-guarded: 2.9 * 10 is 28.999... in IEEE754).
const acFmtMin = (v) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return '0.0';
  return Math.abs(n * 10 - Math.round(n * 10)) < 1e-9 ? n.toFixed(1) : n.toFixed(2);
};

// Review-item verdict key: (clipId, inPoint) survives a protection-driven
// re-plan, where the positional cut ids (cut-<clipId>-<n>) can shift index.
const acKeyOf = (it) => `${it.clipId}@${it.inPoint}`;

function currentAutoCutPlan(silencesByMedia) {
  const targets = autoCutTargets();
  if (!targets.length) return null;
  // S29B: the default source is the full detection cache; the reject flow
  // passes the WORKING map (base detections minus skipped cuts' silences).
  const src = silencesByMedia || state.autoCut.byMedia;
  const byMedia = {};
  for (const { media } of targets) {
    const sil = src[media.id];
    if (sil && sil.length) byMedia[media.id] = sil;
  }
  if (!Object.keys(byMedia).length) return null;
  const clips = targets.map(({ clip }) => ({
    id: clip.id,
    trackId: (findClipTrack(clip.id) || {}).id || null,
    mediaId: clip.mediaId,
    start: clip.start,
    duration: clip.duration,
    speed: clip.speed || 1,
    inPoint: clip.inPoint || 0
  }));
  // S29B: protected pauses are a MEDIA property - both the full plan and the
  // accepted-silences plan run with them (the engine skips silences that
  // overlap an expanded region, with a warning).
  const protectedPauses = {};
  for (const { media } of targets) {
    const pauses = protectedPausesFor(media.id);
    if (pauses.length) protectedPauses[media.id] = pauses;
  }
  return planAutoCut({ clips, silencesByMedia: byMedia }, { ...autoCutOpts(), protectedPauses });
}

// Rebuild the skipped-cut registry from the review state: key -> the cut's
// SOURCE region in its media. The region is the cut's padded source span
// [inPoint, inPoint + duration*speed); acWorkingSilences drops every base
// detection intersecting it.
function acSyncSkipped() {
  acSkipped = new Map();
  if (!acReview) return;
  for (const it of acReview.items) {
    if (it.accepted) continue;
    const clip = getClip(it.clipId);
    if (!clip) continue;
    const speed = clip.speed || 1;
    acSkipped.set(acKeyOf(it), {
      mediaId: clip.mediaId,
      start: it.inPoint,
      end: it.inPoint + it.duration * speed
    });
  }
}

// The dialog's WORKING silencesByMedia map: the intact base detections minus
// every detection intersecting a skipped cut's source region. REJECT FLOW
// (documented): the engine review model is display + selection; the APPLIED
// plan is re-derived from the ACCEPTED silences by running planAutoCut on this
// map - deterministically, so ops/shifts/removedSec recompute per re-plan.
// A cut is padded inward from its (possibly merged) silence, so more than one
// detection can intersect a cut region; all of them drop together. The base
// list is never mutated - re-accepting restores everything.
function acWorkingSilences(targets) {
  const out = {};
  for (const { media } of targets) {
    out[media.id] = (acBaseSilences && acBaseSilences[media.id]) || [];
  }
  for (const reg of acSkipped.values()) {
    const list = out[reg.mediaId];
    if (!list || !list.length) continue;
    out[reg.mediaId] = list.filter(s => !(s.end > reg.start && s.start < reg.end));
  }
  return out;
}

// Re-derive the applied plan from the accepted silences (see acWorkingSilences).
function acReplanFromAccepted() {
  const targets = autoCutTargets();
  if (!targets.length || !acBaseSilences) { acAppliedPlan = null; return; }
  acAppliedPlan = currentAutoCutPlan(acWorkingSilences(targets));
}

// (Re)build the review session from the base detections. preserveVerdicts is
// for protection changes: cut ids are positional (cut-<clipId>-<n>) and the
// protected set can shift them, so previously skipped cuts are re-marked by
// their (clipId, inPoint) key instead. A fresh analysis always resets.
function acRebuildReview(preserveVerdicts) {
  const prevSkipped = preserveVerdicts && acReview
    ? new Set(acReview.items.filter(it => !it.accepted).map(acKeyOf))
    : new Set();
  acFullPlan = currentAutoCutPlan();
  acReview = reviewAutoCutPlan(acFullPlan);
  if (prevSkipped.size) {
    for (const it of acReview.items) {
      if (prevSkipped.has(acKeyOf(it))) acReview = toggleItem(acReview, it.id);
    }
  }
  acSyncSkipped();
  acReplanFromAccepted();
  renderAcReviewList();
  updateAutoCutSummary();
}

async function runAutoCutAnalysis() {
  const runId = ++acRunId;
  const statusEl = $('ac-status');
  const goBtn = $('ac-go');
  if (!window.api || typeof window.api.silences !== 'function') {
    statusEl.textContent = t('autocut.unavailable');
    goBtn.disabled = true;
    return;
  }
  const targets = autoCutTargets();
  if (!targets.length) {
    statusEl.textContent = t('autocut.noclips');
    goBtn.disabled = true;
    return;
  }
  const uniq = [...new Map(targets.map(t => [t.media.id, t.media])).values()];
  const opts = autoCutOpts();
  setAutoCutOpts(opts);
  statusEl.textContent = uniq.length === 1 ? t('autocut.analyzing.one', { n: uniq.length }) : t('autocut.analyzing.many', { n: uniq.length });
  goBtn.disabled = true;
  let done = 0;
  for (const m of uniq) {
    if (runId !== acRunId) return; // superseded by a newer analysis run
    try {
      const res = await window.api.silences(m.path, {
        thresholdDb: opts.thresholdDb,
        minSilenceSec: opts.minSilenceSec,
        mediaDuration: Number.isFinite(m.duration) ? m.duration : undefined
      });
      if (runId !== acRunId) return;
      setAutoCutSilences(m.id, (res && res.silences) || []);
    } catch (e) {
      if (runId !== acRunId) return;
      setAutoCutSilences(m.id, []);
      toast(t('autocut.medfail', { name: m.name, message: e.message }), 'warn');
    }
    done++;
    if (runId === acRunId) statusEl.textContent = t('autocut.progress', { done, total: uniq.length });
  }
  if (runId !== acRunId) return;
  // S29B: snapshot the detections into the review session - the base list is
  // kept INTACT for the whole dialog visit (skips filter a working copy, so
  // re-accepting is reversible) - and build the review list. A re-analysis
  // (slider/preset change) resets the verdicts: the detection set changed.
  acBaseSilences = {};
  for (const m of uniq) {
    const sil = state.autoCut.byMedia[m.id];
    acBaseSilences[m.id] = Array.isArray(sil) ? sil.map(s => ({ ...s })) : [];
  }
  acRebuildReview(false);
}

function updateAutoCutSummary() {
  const summary = $('ac-summary');
  const statusEl = $('ac-status');
  const goBtn = $('ac-go');
  if (!summary) return;
  summary.textContent = '';
  // S29B: the status line reports the DETECTION count (acFullPlan); the
  // summary + Apply button reflect the APPLIED plan - the plan re-derived
  // from the accepted silences (skipped cuts are out of it).
  const detected = acFullPlan ? acFullPlan.cutCount : 0;
  if (!detected) {
    statusEl.textContent = t('autocut.nocuts');
    goBtn.disabled = true;
    return;
  }
  statusEl.textContent = detected === 1 ? t('autocut.found.one', { n: detected }) : t('autocut.found.many', { n: detected });
  const plan = acAppliedPlan;
  const kept = plan ? plan.cutCount : 0;
  goBtn.disabled = !kept;
  const before = timelineDuration();
  const after = Math.max(0, before - (plan ? plan.removedSec : 0));
  const bold = (t) => { const b = document.createElement('b'); b.textContent = t; return b; };
  summary.append(
    bold(kept === 1 ? t('autocut.summary.cuts.one', { n: kept }) : t('autocut.summary.cuts.many', { n: kept })),
    document.createTextNode(t('autocut.summary.removes', { dur: fmtDur(plan ? plan.removedSec : 0) })),
    bold(fmtDur(before)), document.createTextNode(' → '), bold(fmtDur(after))
  );
  for (const w of (acFullPlan && acFullPlan.warnings) || []) {
    const line = document.createElement('div');
    line.textContent = '⚠ ' + w;
    summary.appendChild(line);
  }
}

// ---------- cut review list (Sprint 29B) ----------

function renderAcReviewList() {
  const host = $('ac-review-list');
  const empty = $('ac-review-empty');
  const summary = $('ac-review-summary');
  if (!host) return;
  host.textContent = '';
  const items = acReview ? acReview.items : [];
  if (!items.length) {
    if (empty) empty.classList.remove('hidden');
    if (summary) summary.textContent = '';
    return;
  }
  if (empty) empty.classList.add('hidden');
  for (const it of items) {
    const clip = getClip(it.clipId);
    const media = clip ? getMedia(clip.mediaId) : null;
    const pos = fmtDur(it.start); // mm:ss on the CURRENT (pre-ripple) timeline
    const dur = `${it.duration.toFixed(1)}s`;
    const rem = `${it.removedSec.toFixed(1)}s`;
    const row = document.createElement('div');
    row.className = 'ac-cut-row' + (it.accepted ? '' : ' rejected');
    row.setAttribute('role', 'listitem'); // S19-B: #ac-review-list is role="list"
    row.setAttribute('aria-label', t('autocut.review.row.aria', { pos, dur, rem }));
    // position chip - click jumps the playhead to where the cut sits today
    const posBtn = document.createElement('button');
    posBtn.type = 'button';
    posBtn.className = 'ac-cut-pos';
    posBtn.textContent = pos;
    posBtn.title = t('autocut.review.jump.title');
    posBtn.addEventListener('click', () => setPlayhead(it.start));
    const who = document.createElement('span');
    who.className = 'ac-cut-media';
    who.textContent = (media && media.name) || String(it.clipId);
    const nums = document.createElement('span');
    nums.className = 'ac-cut-dur';
    nums.textContent = t('autocut.review.rowinfo', { dur, rem });
    row.append(posBtn, who, nums);
    if (it.trailing) {
      const tail = document.createElement('span');
      tail.className = 'ac-cut-tail';
      tail.textContent = t('autocut.review.trailing');
      row.appendChild(tail);
    }
    // per-cut verdict toggle: the button offers the OPPOSITE action (the row
    // styling carries the current verdict)
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'mini pill ac-cut-toggle';
    toggle.textContent = it.accepted ? t('autocut.review.skip') : t('autocut.review.keep');
    toggle.setAttribute('aria-pressed', String(it.accepted));
    toggle.addEventListener('click', () => acToggleCut(it.id));
    row.appendChild(toggle);
    host.appendChild(row);
  }
  const s = acReview.summary;
  if (summary) {
    summary.textContent = t('autocut.review.summary', {
      accepted: s.accepted, rejected: s.rejected, dur: fmtDur(s.removedSecAccepted)
    });
  }
}

function acToggleCut(id) {
  if (!acReview) return;
  acReview = toggleItem(acReview, id); // engine: pure new-state verdict flip
  acSyncSkipped();
  acReplanFromAccepted();
  renderAcReviewList();
  updateAutoCutSummary();
}

function acSelectAllCuts() {
  if (!acReview || !acReview.items.length) return;
  acReview = acceptAll(acReview);
  acSyncSkipped();
  acReplanFromAccepted();
  renderAcReviewList();
  updateAutoCutSummary();
}

function acSelectNoneCuts() {
  if (!acReview || !acReview.items.length) return;
  acReview = rejectAll(acReview);
  acSyncSkipped();
  acReplanFromAccepted();
  renderAcReviewList();
  updateAutoCutSummary();
}

// ---------- protect this pause (Sprint 29B) ----------

// The video clip (and its media) under the playhead - the protect target.
// clipAtPlayhead() prefers unlocked video tracks (the main-footage/B-roll
// convention); image media never carries protected pauses (Auto Cut skips
// them, so protecting one would be a no-op promise).
function acProtectTarget() {
  const clip = clipAtPlayhead();
  if (!clip) return null;
  const media = getMedia(clip.mediaId);
  if (!media || media.kind === 'image') return null;
  return { clip, media };
}

// 🛡 PROTECT THIS PAUSE: mark the fixed ±AC_PROTECT_WINDOW_SEC window around
// the playhead as a protected pause of the clip's media. The playhead is a
// TIMELINE position; the window is converted to the media's SOURCE seconds via
// the clip's inPoint/speed (the silencesByMedia contract). Store API: one
// history step; an exact duplicate / out-of-range / cap-reached no-op returns
// false. The engine then never cuts through the region, so the review +
// applied plans are re-derived (verdicts preserved by (clipId, inPoint) key).
function protectPauseAtPlayhead() {
  const found = acProtectTarget();
  if (!found) { toast(t('autocut.protect.noclip'), 'warn'); return false; }
  const { clip, media } = found;
  const speed = clip.speed || 1;
  const src = (clip.inPoint || 0) + (state.playhead - clip.start) * speed;
  const ok = addProtectedPause(media.id, {
    start: src - AC_PROTECT_WINDOW_SEC,
    end: src + AC_PROTECT_WINDOW_SEC
  });
  if (!ok) { toast(t('autocut.protect.dup'), 'warn'); return false; }
  toast(t('autocut.protect.done'), 'good');
  renderAcProtected();
  acRebuildReview(true);
  return true;
}

// The protected-pause list for the media under the playhead: source-second
// ranges + remove buttons. Re-rendered on open, on protect/remove, on store
// changes (undo/redo of a protection) and on playhead moves ACROSS media.
function renderAcProtected() {
  const host = $('ac-protected-list');
  const empty = $('ac-protected-empty');
  const label = $('ac-protected-media');
  if (!host) return;
  host.textContent = '';
  const found = acProtectTarget();
  const mediaId = found ? found.media.id : null;
  acLastProtectMediaId = mediaId;
  if (!found) {
    if (label) label.textContent = '';
    if (empty) { empty.textContent = t('autocut.protect.noclip'); empty.classList.remove('hidden'); }
    return;
  }
  const { media } = found;
  if (label) label.textContent = t('autocut.protect.media', { name: media.name || media.id });
  const pauses = protectedPausesFor(media.id);
  if (!pauses.length) {
    if (empty) { empty.textContent = t('autocut.protect.empty'); empty.classList.remove('hidden'); }
    return;
  }
  if (empty) empty.classList.add('hidden');
  for (const p of pauses) {
    const range = `${p.start.toFixed(1)}s – ${p.end.toFixed(1)}s`;
    const row = document.createElement('div');
    row.className = 'ac-prot-row';
    row.setAttribute('role', 'listitem'); // S19-B: #ac-protected-list is role="list"
    const icon = document.createElement('span');
    icon.className = 'ac-prot-icon';
    icon.textContent = '🛡';
    icon.setAttribute('aria-hidden', 'true');
    const txt = document.createElement('span');
    txt.className = 'ac-prot-range';
    txt.textContent = range;
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'mini close';
    del.textContent = '✕';
    del.title = t('autocut.protect.remove.title');
    del.setAttribute('aria-label', t('autocut.protect.remove.aria', { range }));
    del.addEventListener('click', () => {
      if (removeProtectedPause(media.id, p.id)) {
        toast(t('autocut.protect.removed'), 'info', 1800);
        renderAcProtected();
        acRebuildReview(true);
      }
    });
    row.append(icon, txt, del);
    host.appendChild(row);
  }
}

// ---------- sensitivity presets (Sprint 29B) ----------

// PRECEDENCE (documented, matching the CLI's flag > preset > default): an
// explicit slider edit always wins - the chips only seed the sliders and ride
// the same debounced re-analysis path a slider move uses. A chip lights up
// while the sliders sit exactly on its values.
function acApplyPreset(id) {
  const p = presetById(id);
  if (!p) return;
  $('ac-threshold').value = String(p.thresholdDb);
  $('ac-min').value = String(p.minSilenceSec);
  acRerunDebounced();
}

function acUpdatePresetChips() {
  const th = parseFloat($('ac-threshold').value);
  const mn = parseFloat($('ac-min').value);
  for (const [id, elId] of Object.entries(AC_PRESET_CHIP_IDS)) {
    const p = presetById(id);
    const chip = $(elId);
    if (!chip || !p) continue;
    const active = p.thresholdDb === th && Math.abs(p.minSilenceSec - mn) < 1e-6;
    chip.classList.toggle('active', active);
    chip.setAttribute('aria-pressed', String(active));
  }
}

function acRerunDebounced() {
  $('ac-threshold-val').textContent = `${$('ac-threshold').value} dB`;
  $('ac-min-val').textContent = `${acFmtMin(parseFloat($('ac-min').value))}s`;
  acUpdatePresetChips();
  clearTimeout(acDebounce);
  acDebounce = setTimeout(runAutoCutAnalysis, 450);
}

function openAutoCut() {
  if (!state.project) return;
  $('ac-threshold').value = String(state.autoCut.thresholdDb);
  $('ac-min').value = String(state.autoCut.minSilenceSec);
  $('ac-threshold-val').textContent = `${state.autoCut.thresholdDb} dB`;
  $('ac-min-val').textContent = `${acFmtMin(Number(state.autoCut.minSilenceSec))}s`;
  $('ac-summary').textContent = '';
  // S29B: a fresh review session per open - the analysis run repopulates it.
  acReview = null;
  acFullPlan = null;
  acAppliedPlan = null;
  acSkipped = new Map();
  acBaseSilences = null;
  renderAcReviewList();
  renderAcProtected();
  acUpdatePresetChips();
  $('autocut-modal').classList.remove('hidden');
  runAutoCutAnalysis();
}

function applyAutoCut() {
  // S29B: apply the APPLIED plan - the plan re-derived from the accepted
  // silences (skipped cuts are out). One history step: store.applyAutoCutPlan
  // pushes a single undo entry for the whole fragment rebuild.
  const plan = acAppliedPlan;
  if (!plan || !plan.cutCount) { toast(t('autocut.nothingtocut'), 'warn'); return; }
  const applied = applyAutoCutPlan(plan);
  $('autocut-modal').classList.add('hidden');
  zoomFit();
  refreshPreviewEmpty();
  toast(t('autocut.done', { cuts: plan.cutCount, dur: fmtDur(plan.removedSec) }), 'good', 4200);
  setStatus(applied === 1 ? t('autocut.status.one', { n: applied }) : t('autocut.status.many', { n: applied }));
}

function wireAutoCut() {
  $('btn-autocut').addEventListener('click', openAutoCut);
  $('ac-close').addEventListener('click', () => $('autocut-modal').classList.add('hidden'));
  $('ac-cancel').addEventListener('click', () => $('autocut-modal').classList.add('hidden'));
  $('ac-go').addEventListener('click', applyAutoCut);
  // S29B: sensitivity preset chips (explicit slider edits still win)
  for (const [id, elId] of Object.entries(AC_PRESET_CHIP_IDS)) {
    $(elId).addEventListener('click', () => acApplyPreset(id));
  }
  // S29B: review-list batch verdicts + protect-this-pause
  $('ac-select-all').addEventListener('click', acSelectAllCuts);
  $('ac-select-none').addEventListener('click', acSelectNoneCuts);
  $('ac-protect').addEventListener('click', protectPauseAtPlayhead);
  $('ac-threshold').addEventListener('input', acRerunDebounced);
  $('ac-min').addEventListener('input', acRerunDebounced);
  // S29B: the protect section follows the playhead (across media only - the
  // list content is per-media) and undo/redo of a protection while open.
  const acOpen = () => !$('autocut-modal').classList.contains('hidden');
  on('playhead', () => {
    if (!acOpen()) return;
    const found = acProtectTarget();
    const id = found ? found.media.id : null;
    if (id === acLastProtectMediaId) return;
    renderAcProtected();
  });
  on('change', () => { if (acOpen()) renderAcProtected(); });
  // timeline.js context menu opens the dialog through the store event bus
  on('autocut-open', openAutoCut);
}

// ---------- scene cuts (shot-change intelligence) ----------
// Modeled on Auto Cut: analyze every unique video source on the timeline,
// cache the scene changes in the scenes.js session cache (timeline.js stripes
// the clips from it), then offer markers / jump-cuts / B-roll drops.
let scRunId = 0;
let scDebounce = null;
let scLastThreshold = SCENE_DEFAULTS.threshold;
let scMinGapSec = 8;

function sceneCutVideoClips() {
  // video clips with their media, in track order; images and audio are skipped
  const out = [];
  for (const t of state.project.tracks) {
    if (t.kind !== 'video') continue;
    for (const c of t.clips) {
      const m = getMedia(c.mediaId);
      if (m && m.kind !== 'image') out.push({ clip: c, media: m });
    }
  }
  return out;
}

function sceneCutClipsPayload(targets) {
  return targets.map(({ clip }) => ({
    id: clip.id, mediaId: clip.mediaId,
    start: clip.start, duration: clip.duration,
    speed: clip.speed || 1, inPoint: clip.inPoint || 0
  }));
}

function sceneCutScenesByMedia(targets) {
  const byMedia = {};
  for (const { media } of targets) {
    const sc = getSceneData(media.id);
    if (sc && sc.length) byMedia[media.id] = sc;
  }
  return byMedia;
}

async function runSceneAnalysis() {
  const runId = ++scRunId;
  const statusEl = $('sc-status');
  if (!window.api || typeof window.api.scenes !== 'function') {
    statusEl.textContent = t('scenecut.unavailable');
    return;
  }
  const targets = sceneCutVideoClips();
  if (!targets.length) {
    statusEl.textContent = t('scenecut.noclips');
    renderSceneCuts();
    return;
  }
  const threshold = clamp(parseFloat($('sc-threshold').value), 0.1, 0.9);
  scLastThreshold = threshold;
  const uniq = [...new Map(targets.map(t => [t.media.id, t.media])).values()];
  statusEl.textContent = uniq.length === 1 ? t('scenecut.analyzing.one', { n: uniq.length }) : t('scenecut.analyzing.many', { n: uniq.length });
  let total = 0, done = 0, failed = 0;
  for (const m of uniq) {
    if (runId !== scRunId) return; // superseded by a newer analysis run
    try {
      const res = await window.api.scenes(m.path, {
        threshold,
        mediaDuration: Number.isFinite(m.duration) ? m.duration : undefined
      });
      if (runId !== scRunId) return;
      const scenes = (res && res.scenes) || [];
      setSceneData(m.id, scenes);
      total += scenes.length;
    } catch (e) {
      if (runId !== scRunId) return;
      setSceneData(m.id, []);
      failed++;
      toast(t('scenecut.medfail', { name: m.name, message: e.message }), 'warn');
    }
    done++;
    if (runId === scRunId) statusEl.textContent = t('scenecut.progress', { done, total: uniq.length });
  }
  if (runId !== scRunId) return;
  renderSceneCuts();
  if (total) {
    statusEl.textContent = t(total === 1 ? 'scenecut.found.one' : 'scenecut.found.many', {
      total,
      failedNote: failed ? t(failed === 1 ? 'scenecut.found.failedsrc.one' : 'scenecut.found.failedsrc.many', { n: failed }) : ''
    });
  } else {
    statusEl.textContent = failed
      ? t('scenecut.allfailed')
      : t('scenecut.noscenes');
  }
}

function renderSceneCuts() {
  const listEl = $('sc-list');
  const brollEl = $('sc-broll');
  const hintEl = $('sc-broll-hint');
  const markersBtn = $('sc-markers');
  const jumpBtn = $('sc-jumpcut');
  if (!listEl || !brollEl) return;
  listEl.textContent = '';
  brollEl.textContent = '';
  const targets = sceneCutVideoClips();
  const byMedia = sceneCutScenesByMedia(targets);
  const fps = state.project.fps;
  let totalScenes = 0;

  // per-clip scene list — planSceneMarkers does the source -> timeline conversion
  const markers = planSceneMarkers({ clips: sceneCutClipsPayload(targets), scenesByMedia: byMedia });
  for (const { clip, media } of targets) {
    const mine = markers.filter(m => m.clipId === clip.id);
    totalScenes += mine.length;
    const row = document.createElement('div');
    row.className = 'sc-clip-row';
    const head = document.createElement('div');
    head.className = 'sc-clip-head';
    const name = document.createElement('span');
    name.textContent = `🎞 ${media.name}`;
    const count = document.createElement('span');
    count.className = 'sc-count';
    count.textContent = mine.length === 1 ? t('scenecut.count.one', { n: mine.length }) : t('scenecut.count.many', { n: mine.length });
    head.append(name, count);
    const times = document.createElement('div');
    times.className = 'sc-times';
    times.textContent = mine.length
      ? mine.map(m => fmtTC(m.time, fps)).join(' · ')
      : t('scenecut.noinside');
    row.append(head, times);
    listEl.appendChild(row);
  }
  if (!targets.length) {
    const row = document.createElement('div');
    row.className = 'sc-times';
    row.textContent = t('scenecut.empty');
    listEl.appendChild(row);
  }
  markersBtn.disabled = !totalScenes;
  jumpBtn.disabled = !totalScenes;

  // B-roll candidates: long shots per analyzed source, mapped onto the timeline
  // through the first clip of that media that still covers the shot.
  for (const [mediaId, scenes] of Object.entries(byMedia)) {
    const media = getMedia(mediaId);
    if (!media) continue;
    const cands = sceneCandidates(scenes, {
      minGapSec: scMinGapSec,
      mediaDuration: Number(media.duration) > 0 ? Number(media.duration) : undefined
    });
    for (const c of cands) {
      let tl = null;
      for (const { clip, media: m2 } of targets) {
        if (m2.id !== mediaId) continue;
        tl = mapSourceRange(clip, c.from, c.to);
        if (tl) break;
      }
      if (!tl) continue; // the clip covering this shot was trimmed away
      const row = document.createElement('div');
      row.className = 'sc-broll-row';
      const info = document.createElement('div');
      info.className = 'sc-broll-info';
      const line1 = document.createElement('span');
      line1.textContent = t('scenecut.broll.shotline', { name: media.name, from: fmtDur(c.from), to: fmtDur(c.to), dur: fmtDur(c.duration) });
      const line2 = document.createElement('span');
      line2.className = 'sc-broll-sub';
      line2.textContent = t('scenecut.broll.tlstart', { tc: fmtTC(tl.from, fps) });
      info.append(line1, line2);
      const btn = document.createElement('button');
      btn.className = 'mini pill';
      btn.textContent = t('scenecut.broll.drop');
      btn.addEventListener('click', () => dropBroll(tl));
      row.append(info, btn);
      brollEl.appendChild(row);
    }
  }
  if (hintEl) hintEl.classList.toggle('hidden', brollEl.childNodes.length > 0);
  renderBrollSuggestions(); // Sprint 18B: short-shot suggestions ride along
}

function populateSceneMediaPicker() {
  const sel = $('sc-media');
  if (!sel) return;
  const prev = sel.value;
  sel.textContent = '';
  const items = state.project.media.filter(m => m.kind !== 'audio');
  for (const m of items) {
    const opt = document.createElement('option');
    opt.value = m.id;
    opt.textContent = m.kind === 'image' ? `${m.name} (photo)` : m.name;
    sel.appendChild(opt);
  }
  if (prev && items.some(m => m.id === prev)) sel.value = prev;
  else if (items.length) sel.value = items[0].id;
}

// Sprint 18B: the drop logic is now media-agnostic (dropBrollAt) so the
// short-shot suggestion chips can drop THEIR pick directly; dropBroll keeps
// the scene-cuts picker behavior (its button passes the picker's value).
function dropBrollAt(mediaId, tlRange) {
  const media = getMedia(mediaId);
  if (!media) { toast(t('scenecut.broll.needpick'), 'warn'); return; }
  // first unlocked, clip-free video track; otherwise a fresh "B-roll" track
  // (buildMontage pattern) so the drop never transitions with the main edit
  let track = state.project.tracks.find(t => t.kind === 'video' && !t.locked && !t.clips.length);
  if (!track) {
    track = addTrack('video');
    track.name = 'B-roll';
    emit('change');
  }
  const clip = addClipToTrack(track.id, mediaId, tlRange.from);
  if (!clip) { toast(t('scenecut.broll.addfail'), 'bad'); return; }
  // cover the candidate shot when the B-roll runs longer than it
  const cap = Number(media.duration) > 0 ? Number(media.duration) : clip.duration;
  const want = Math.min(tlRange.duration, cap);
  if (want >= 0.1 && want < clip.duration - 0.01) {
    clip.duration = want;
    reconcileTrack(track);
    emit('change');
  }
  zoomFit();
  refreshPreviewEmpty();
  toast(t('scenecut.broll.dropped', { name: media.name, tc: fmtTC(tlRange.from, state.project.fps) }), 'good', 3800);
  setStatus(t('scenecut.broll.droppedstatus', { track: track.name }));
}

function dropBroll(tlRange) {
  dropBrollAt($('sc-media').value, tlRange);
}

function addSceneMarkers() {
  const targets = sceneCutVideoClips();
  const byMedia = sceneCutScenesByMedia(targets);
  const markers = planSceneMarkers({ clips: sceneCutClipsPayload(targets), scenesByMedia: byMedia });
  if (!markers.length) { toast(t('scenecut.markers.none'), 'warn'); return; }
  for (const m of markers) addMarker(m.time, 'scene');
  toast(markers.length === 1 ? t('scenecut.markers.added.one', { n: markers.length }) : t('scenecut.markers.added.many', { n: markers.length }), 'good');
  setStatus(markers.length === 1 ? t('scenecut.markers.status.one', { n: markers.length }) : t('scenecut.markers.status.many', { n: markers.length }));
}

function jumpCutScenes() {
  const targets = sceneCutVideoClips();
  const byMedia = sceneCutScenesByMedia(targets);
  let cuts = 0, skipped = 0;
  for (const { clip, media } of targets) {
    const scenes = byMedia[media.id];
    if (!scenes) continue;
    const track = findClipTrack(clip.id);
    if (track && track.locked) { skipped++; continue; }
    // Collect this clip's scene times BEFORE splitting: splitClipAt replaces the
    // clip with two halves (new ids), so walk rightwards through the returned
    // right half instead of re-finding clips by id.
    const times = planSceneMarkers({
      clips: [{
        id: clip.id, mediaId: clip.mediaId,
        start: clip.start, duration: clip.duration,
        speed: clip.speed || 1, inPoint: clip.inPoint || 0
      }],
      scenesByMedia: byMedia
    }).map(m => m.time);
    let cur = clip;
    for (const t of times) {
      const next = splitClipAt(cur, t);
      if (next) cuts++;
      else skipped++; // too close to an edge of the remaining piece
    }
  }
  if (!cuts) {
    toast(skipped
      ? t('scenecut.jumpcut.tooclose')
      : t('scenecut.jumpcut.none'), 'warn');
    return;
  }
  $('scenecut-modal').classList.add('hidden'); // structure changed; reopen to re-analyze
  zoomFit();
  refreshPreviewEmpty();
  toast(cuts === 1 ? t('scenecut.jumpcut.done.one', { n: cuts }) : t('scenecut.jumpcut.done.many', { n: cuts }), 'good', 4200);
  setStatus(t(cuts === 1 ? 'scenecut.jumpcut.status.one' : 'scenecut.jumpcut.status.many', {
      cuts,
      skippedNote: skipped ? t('scenecut.jumpcut.skippednote', { n: skipped }) : ''
    }));
}

function openSceneCuts() {
  if (!state.project) return;
  $('sc-threshold').value = String(scLastThreshold);
  $('sc-threshold-val').textContent = String(scLastThreshold);
  $('sc-min').value = String(scMinGapSec);
  $('sc-min-val').textContent = `${scMinGapSec}s`;
  $('sg-sec').value = String(sgMaxSec); // Sprint 18B: keep the suggestion limit in sync
  populateSceneMediaPicker();
  $('scenecut-modal').classList.remove('hidden');
  renderSceneCuts();   // show whatever is already cached right away
  runSceneAnalysis();  // …then refresh it, like Auto Cut does on open
}

function wireSceneCuts() {
  $('btn-scenecuts').addEventListener('click', openSceneCuts);
  $('sc-close').addEventListener('click', () => $('scenecut-modal').classList.add('hidden'));
  $('sc-done').addEventListener('click', () => $('scenecut-modal').classList.add('hidden'));
  $('sc-markers').addEventListener('click', addSceneMarkers);
  $('sc-jumpcut').addEventListener('click', jumpCutScenes);
  const rerun = () => {
    $('sc-threshold-val').textContent = $('sc-threshold').value;
    clearTimeout(scDebounce);
    scDebounce = setTimeout(runSceneAnalysis, 450);
  };
  $('sc-threshold').addEventListener('input', rerun);
  $('sc-min').addEventListener('input', () => {
    scMinGapSec = parseFloat($('sc-min').value) || 8;
    $('sc-min-val').textContent = `${scMinGapSec}s`;
    renderSceneCuts(); // candidate list only — no re-analysis needed
  });
  // Sprint 18B: the short-shot suggestion limit re-renders the suggestion list
  // only (no re-analysis - the scene cache is threshold-independent here)
  $('sg-sec').addEventListener('input', () => {
    const v = parseFloat($('sg-sec').value);
    sgMaxSec = Number.isFinite(v) ? clamp(v, 1, 15) : 4;
    renderBrollSuggestions();
  });
  // timeline.js context menu opens the dialog through the store event bus
  on('scenes-open', openSceneCuts);
}

// ============================================================================
// Media & Project Management (Sprint 18B, task-42) - the GUI half of the
// shipped S18-A engine (store.js media-organization APIs + mediaorg.js pure
// helpers + main.js Sprint 18A IPC). Four surfaces live here:
//   🗂 smart albums   saved smartAlbumQuery filter sets over the library
//   📦 disk report    diskUsage -> diskReportRows table + orphan/missing math
//   🕘 versions       snapshots() list + snapshot/restore with the safety copy
//   💡 B-roll ideas   short-shot gaps -> suggestBroll picks -> dropBrollAt
//
// ALBUM PERSISTENCE DECISION (documented): a project-field album would need a
// store.js/validate.js change, which is OUT of S18-B scope - so saved albums
// live in the house ui-prefs file (userData/ui-prefs.json via the S8 tour's
// readUiPrefs/writeUiPrefs) and the ACTIVE album is session-only. Projects
// stay shareable: filter sets are machine-local UI preferences, like the tour
// flag, never .ncproj content.
// ============================================================================

// ---------- smart albums ----------
const SMART_ALBUM_MAX = 24;        // saved-album cap (documented)
const SMART_ALBUM_NAME_MAX = 40;   // name cap (code points, like the engine caps)
let smartAlbums = null;            // null = not loaded from ui-prefs yet
let activeAlbumId = null;          // session-only: which album filters the bin

// The library the bin renders: everything, or the active album's query
// results (smartAlbumQuery is junk-tolerant, so a hand-edited ui-prefs file
// can never break the panel).
function mediaBinList() {
  const all = state.project.media;
  const album = activeAlbumId ? (smartAlbums || []).find(a => a.id === activeAlbumId) : null;
  if (!album) return all;
  return smartAlbumQuery(all, album.criteria || {}).media;
}

function updateMediaAlbumBar() {
  const bar = $('media-album-bar');
  if (!bar) return;
  const album = activeAlbumId ? (smartAlbums || []).find(a => a.id === activeAlbumId) : null;
  if (!album) {
    activeAlbumId = null;
    bar.classList.add('hidden');
    return;
  }
  bar.classList.remove('hidden');
  const n = mediaBinList().length;
  $('media-album-name').textContent = album.name;
  $('media-album-count').textContent = `${n} result${n === 1 ? '' : 's'}`;
}

// ui-prefs -> sanitized album list (the load path repairs like every other
// untrusted input here; junk albums drop with a console note, never a crash).
function sanitizeAlbums(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const a of raw) {
    if (!a || typeof a !== 'object' || Array.isArray(a)) continue;
    const name = typeof a.name === 'string' ? a.name.trim().slice(0, SMART_ALBUM_NAME_MAX) : '';
    if (!name) continue;
    out.push({
      id: typeof a.id === 'string' && a.id ? a.id : uid(),
      name,
      criteria: (a.criteria && typeof a.criteria === 'object' && !Array.isArray(a.criteria)) ? a.criteria : {}
    });
    if (out.length >= SMART_ALBUM_MAX) break;
  }
  return out;
}

async function loadSmartAlbums() {
  if (smartAlbums !== null) return;
  try {
    const prefs = await readUiPrefs();
    smartAlbums = sanitizeAlbums(prefs.smartAlbums);
  } catch (e) {
    smartAlbums = []; // unreadable prefs: session-only albums for now
  }
}

async function persistSmartAlbums() {
  try { await writeUiPrefs({ smartAlbums: smartAlbums || [] }); }
  catch (e) { /* the album system must never break the app */ }
}

// The filter form -> smartAlbumQuery criteria. All-checked kinds means "any"
// (the criterion is omitted - smartAlbumQuery treats an empty list as
// unconfigured, and all three kinds cover the whole library anyway).
function saCriteriaFromForm() {
  const criteria = {};
  const kinds = [];
  if ($('sa-kind-video').checked) kinds.push('video');
  if ($('sa-kind-image').checked) kinds.push('image');
  if ($('sa-kind-audio').checked) kinds.push('audio');
  if (kinds.length && kinds.length < 3) criteria.kinds = kinds;
  const tags = $('sa-tags').value.split(',').map(s => s.trim()).filter(Boolean);
  if (tags.length) criteria.tags = tags;
  const rMin = $('sa-rating').value;
  if (rMin !== '') criteria.ratingMin = Number(rMin);
  const kw = $('sa-keyword').value.trim();
  if (kw) criteria.keyword = kw;
  const nm = $('sa-nameinc').value.trim();
  if (nm) criteria.nameIncludes = nm;
  return criteria;
}

function albumSummary(a) {
  const c = (a && a.criteria) || {};
  const parts = [];
  if (Array.isArray(c.kinds) && c.kinds.length) parts.push(c.kinds.join('+'));
  if (Array.isArray(c.tags) && c.tags.length) parts.push('#' + c.tags.join(' #'));
  if (typeof c.ratingMin === 'number' && Number.isFinite(c.ratingMin)) parts.push(`≥${c.ratingMin}★`);
  if (typeof c.keyword === 'string' && c.keyword) parts.push(`kw:${c.keyword}`);
  if (typeof c.nameIncludes === 'string' && c.nameIncludes) parts.push(`"${c.nameIncludes}"`);
  return parts.length ? parts.join(' · ') : 'everything';
}

const SA_PREVIEW_MAX = 60; // preview rows before "apply the album to see all"

function renderSaResults() {
  const host = $('sa-results');
  const count = $('sa-count');
  if (!host) return;
  const { media } = smartAlbumQuery(state.project.media, saCriteriaFromForm());
  if (count) {
    count.textContent = t('sa.resultcount', { n: media.length, total: state.project.media.length });
  }
  host.textContent = '';
  for (const m of media.slice(0, SA_PREVIEW_MAX)) {
    const row = document.createElement('div');
    row.className = 'sa-row';
    row.setAttribute('role', 'listitem'); // S19-B: #sa-results is role="list"
    row.draggable = true;
    row.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData('text/novacut-media', m.id);
      e.dataTransfer.effectAllowed = 'copy';
    });
    const info = document.createElement('div');
    info.className = 'sa-row-info';
    const line1 = document.createElement('span');
    const rating = clampMediaRating(m.rating);
    line1.textContent = `${m.kind === 'image' ? '🖼' : m.kind === 'audio' ? '🎵' : '🎬'} ${m.name}${rating !== null ? ' · ' + '★'.repeat(rating) : ''}`;
    const line2 = document.createElement('span');
    line2.className = 'sa-row-sub';
    const tags = Array.isArray(m.tags) ? m.tags : [];
    line2.textContent = [
      m.kind === 'image' ? t('media.kind.still') : fmtDur(m.duration),
      tags.length ? '#' + tags.join(' #') : ''
    ].filter(Boolean).join(' · ');
    info.append(line1, line2);
    row.appendChild(info);
    const atPlay = document.createElement('button');
    atPlay.className = 'mini pill';
    atPlay.type = 'button';
    atPlay.textContent = t('sa.atplayhead');
    atPlay.title = t('sa.atplayhead.title', { name: m.name });
    atPlay.addEventListener('click', () => addMediaAtPlayhead(m));
    const atEnd = document.createElement('button');
    atEnd.className = 'mini pill';
    atEnd.type = 'button';
    atEnd.textContent = t('sa.atend');
    atEnd.title = t('sa.atend.title', { name: m.name });
    atEnd.addEventListener('click', () => addMediaAtEnd(m));
    const hint = document.createElement('span');
    hint.className = 'sa-row-sub';
    hint.textContent = t('sa.draghint');
    row.append(atPlay, atEnd, hint);
    host.appendChild(row);
  }
  if (media.length > SA_PREVIEW_MAX) {
    const more = document.createElement('div');
    more.className = 'sa-row-sub';
    more.textContent = t('sa.more', { n: media.length - SA_PREVIEW_MAX });
    host.appendChild(more);
  }
  if (!media.length && state.project.media.length) {
    const none = document.createElement('div');
    none.className = 'export-hint';
    none.textContent = t('sa.nomatch');
    host.appendChild(none);
  }
}

function renderSmartAlbumList() {
  const host = $('sa-albums');
  const pill = $('sa-albums-count');
  if (!host) return;
  host.textContent = '';
  const albums = smartAlbums || [];
  if (pill) pill.textContent = albums.length ? `${albums.length} / ${SMART_ALBUM_MAX}` : '';
  if (!albums.length) {
    const empty = document.createElement('div');
    empty.className = 'export-hint';
    empty.textContent = t('sa.noalbums');
    host.appendChild(empty);
    return;
  }
  for (const a of albums) {
    const row = document.createElement('div');
    row.className = 'sa-row' + (a.id === activeAlbumId ? ' active' : '');
    row.setAttribute('role', 'listitem'); // S19-B: #sa-albums is role="list"
    const info = document.createElement('div');
    info.className = 'sa-row-info';
    const line1 = document.createElement('span');
    line1.className = 'sa-row-name';
    line1.textContent = '🗂 ' + a.name;
    const line2 = document.createElement('span');
    line2.className = 'sa-row-sub';
    line2.textContent = albumSummary(a);
    info.append(line1, line2);
    row.appendChild(info);
    const apply = document.createElement('button');
    apply.className = 'mini pill';
    apply.type = 'button';
    apply.textContent = a.id === activeAlbumId ? '✓ Applied' : 'Apply';
    apply.title = 'Filter the media panel by this album';
    apply.disabled = a.id === activeAlbumId;
    apply.addEventListener('click', () => applySmartAlbum(a.id));
    const del = document.createElement('button');
    del.className = 'mini close';
    del.type = 'button';
    del.textContent = '✕';
    del.title = `Delete album "${a.name}"`;
    del.setAttribute('aria-label', del.title);
    del.addEventListener('click', () => deleteSmartAlbum(a.id));
    row.append(apply, del);
    host.appendChild(row);
  }
}

function saveSmartAlbum() {
  const name = $('sa-album-name').value.trim().slice(0, SMART_ALBUM_NAME_MAX);
  if (!name) { toast(t('albums.namereq'), 'warn'); return; }
  if ((smartAlbums || []).length >= SMART_ALBUM_MAX) {
    toast(t('albums.cap', { max: SMART_ALBUM_MAX }), 'warn');
    return;
  }
  const album = { id: uid(), name, criteria: saCriteriaFromForm() };
  smartAlbums = [...(smartAlbums || []), album];
  persistSmartAlbums();
  $('sa-album-name').value = '';
  renderSmartAlbumList();
  toast(t('albums.saved.toast', { name }), 'good', 3800);
}

function applySmartAlbum(id) {
  activeAlbumId = id;
  const a = (smartAlbums || []).find(x => x.id === id);
  $('albums-modal').classList.add('hidden');
  switchTab('media');
  renderMediaBin();
  renderSmartAlbumList();
  toast(t('albums.applied', { name: a ? a.name : '' }), 'good');
  setStatus(t('albums.filtering.status', { name: a ? a.name : '' }));
}

function deleteSmartAlbum(id) {
  const a = (smartAlbums || []).find(x => x.id === id);
  smartAlbums = (smartAlbums || []).filter(x => x.id !== id);
  if (activeAlbumId === id) activeAlbumId = null;
  persistSmartAlbums();
  renderSmartAlbumList();
  renderMediaBin();
  toast(a ? t('albums.deleted', { name: a.name }) : t('albums.deleted.noname'), 'info', 2200);
}

async function openAlbums() {
  if (!state.project) return;
  await loadSmartAlbums();
  renderSaResults();
  renderSmartAlbumList();
  $('albums-modal').classList.remove('hidden');
}

function wireAlbums() {
  $('btn-albums').addEventListener('click', openAlbums);
  $('sa-close').addEventListener('click', () => $('albums-modal').classList.add('hidden'));
  $('sa-done').addEventListener('click', () => $('albums-modal').classList.add('hidden'));
  $('sa-save').addEventListener('click', saveSmartAlbum);
  $('media-album-clear').addEventListener('click', () => {
    activeAlbumId = null;
    renderMediaBin();
  });
  for (const id of ['sa-kind-video', 'sa-kind-image', 'sa-kind-audio', 'sa-tags', 'sa-rating', 'sa-keyword', 'sa-nameinc']) {
    $(id).addEventListener('input', renderSaResults);
    $(id).addEventListener('change', renderSaResults);
  }
}

// ---------- 📦 disk report ----------
let diskReport = null;    // last diskReportRows() result (null = not scanned)
let diskFilter = 'all';   // all | used | orphan | missing
let diskSort = 'library'; // library | size | name

async function openDiskReport() {
  if (!state.project) return;
  $('disk-modal').classList.remove('hidden');
  await runDiskScan();
}

async function runDiskScan() {
  const status = $('dk-status');
  const hint = $('dk-hint');
  if (!state.currentFile) {
    // main.js stats the paths the SAVED project file references - an unsaved
    // project has nothing on disk to scan yet.
    diskReport = null;
    $('dk-totals').classList.add('hidden');
    $('dk-table').textContent = '';
    if (status) status.textContent = '';
    if (hint) {
      hint.classList.remove('hidden');
      hint.textContent = t('disk.unsaved.hint');
    }
    return;
  }
  if (hint) hint.classList.add('hidden');
  if (status) status.textContent = t('disk.status');
  try {
    const res = await window.api.diskUsage(state.currentFile);
    const sizes = diskSizesFromFiles(res && res.files);
    diskReport = diskReportRows(state.project.media, sizes, allClips());
    renderDiskReport();
    if (status) status.textContent = '';
  } catch (e) {
    diskReport = null;
    $('dk-totals').classList.add('hidden');
    $('dk-table').textContent = '';
    if (status) status.textContent = t('disk.scanfailed', { message: String((e && e.message) || e).slice(0, 200) });
  }
}

function renderDiskReport() {
  const table = $('dk-table');
  if (!table || !diskReport) return;
  $('dk-totals').classList.remove('hidden');
  const orphanRows = diskReport.rows.filter(r => !r.usedByClips);
  $('dk-total-bytes').textContent = formatBytes(diskReport.totalBytes);
  $('dk-orphan-bytes').textContent = formatBytes(diskReport.orphanBytes);
  $('dk-orphan-count').textContent = orphanRows.length === 1 ? t('disk.filecount.one') : t('disk.filecount.many', { n: orphanRows.length });
  $('dk-missing-count').textContent = diskReport.missingBytes === 1 ? t('disk.filecount.one') : t('disk.filecount.many', { n: diskReport.missingBytes });
  // filter + sort (the report itself stays in library order; views derive)
  let rows = diskReport.rows;
  if (diskFilter === 'used') rows = rows.filter(r => r.usedByClips);
  else if (diskFilter === 'orphan') rows = rows.filter(r => !r.usedByClips);
  else if (diskFilter === 'missing') rows = rows.filter(r => r.sizeBytes === null);
  if (diskSort === 'size') {
    rows = [...rows].sort((a, b) => (b.sizeBytes === null ? -1 : b.sizeBytes) - (a.sizeBytes === null ? -1 : a.sizeBytes));
  } else if (diskSort === 'name') {
    rows = [...rows].sort((a, b) => {
      const na = a.name.toLowerCase(), nb = b.name.toLowerCase();
      return na < nb ? -1 : na > nb ? 1 : 0;
    });
  }
  table.textContent = '';
  const head = document.createElement('div');
  head.className = 'dk-row dk-head';
  // S19-B: the column header is visual scaffolding - screen readers get a
  // composed aria-label per data row instead (below).
  head.setAttribute('aria-hidden', 'true');
  for (const [cls, label] of [
    ['dk-c-name', t('disk.col.name')], ['dk-c-size', t('disk.col.size')], ['dk-c-used', t('disk.col.used')],
    ['dk-c-clips', t('disk.col.clips')], ['dk-c-act', '']
  ]) {
    const cell = document.createElement('span');
    cell.className = cls;
    cell.textContent = label;
    head.appendChild(cell);
  }
  table.appendChild(head);
  if (!rows.length) {
    const empty = document.createElement('div');
    empty.className = 'export-hint';
    empty.textContent = diskReport.rows.length
      ? t('disk.empty.filter')
      : t('disk.empty.library');
    table.appendChild(empty);
    return;
  }
  for (const r of rows) {
    const row = document.createElement('div');
    row.className = 'dk-row';
    row.setAttribute('role', 'listitem'); // S19-B: #dk-table is role="list"
    // one-line summary of the grid cells for screen readers (existing literals)
    row.setAttribute('aria-label', t('disk.row.aria', {
      name: r.name,
      size: r.sizeBytes === null ? t('disk.state.missing') : formatBytes(r.sizeBytes),
      used: r.usedByClips ? t('disk.used.timeline') : t('disk.used.orphan'),
      clips: r.clipCount === 1 ? t('disk.row.clip.one') : t('disk.row.clip.many', { n: r.clipCount })
    }));
    const name = document.createElement('span');
    name.className = 'dk-c-name';
    name.textContent = r.name;
    const media = r.mediaId ? getMedia(r.mediaId) : null;
    name.title = media ? media.path : r.name;
    const size = document.createElement('span');
    size.className = 'dk-c-size';
    if (r.sizeBytes === null) {
      const chip = document.createElement('span');
      chip.className = 'dk-chip missing';
      chip.textContent = t('disk.state.missing');
      chip.title = t('disk.chip.missing.title');
      size.appendChild(chip);
    } else {
      size.textContent = formatBytes(r.sizeBytes);
    }
    const used = document.createElement('span');
    used.className = 'dk-c-used';
    used.textContent = r.usedByClips ? '✓' : '—';
    used.title = r.usedByClips ? t('disk.used.title.yes') : t('disk.used.title.no');
    const clips = document.createElement('span');
    clips.className = 'dk-c-clips';
    clips.textContent = String(r.clipCount);
    const act = document.createElement('span');
    act.className = 'dk-c-act';
    if (r.sizeBytes === null && media) {
      const relink = document.createElement('button');
      relink.className = 'mini pill';
      relink.type = 'button';
      relink.textContent = t('relink.button');
      relink.title = t('relink.title', { name: r.name });
      relink.addEventListener('click', () => relinkMedia(media));
      act.appendChild(relink);
    } else if (!r.usedByClips && r.sizeBytes !== null) {
      const chip = document.createElement('span');
      chip.className = 'dk-chip orphan';
      chip.textContent = t('disk.state.orphan');
      chip.title = t('disk.chip.orphan.title');
      act.appendChild(chip);
    }
    row.append(name, size, used, clips, act);
    table.appendChild(row);
  }
}

// Relink decision (documented, task-42 deliverable 6): S18-B studied the
// existing flow and found NONE - app.js had no missing-media/relink handling
// at all (the README troubleshooting line promised a media-panel relink that
// never existed), and the store has no path-replacement API (store.js is out
// of S18-B scope). So instead of skipping, the wizard lives here as a
// disk-report-assisted single-media relink on the house bulk-mutation pattern
// (pushHistory + direct patch + emit - the renameMulticamGroup precedent):
// pick a replacement, probe it, accept only a kind-compatible file, patch
// path/dimensions, refresh the thumbnail, ONE undo step. The display name is
// KEPT (tags/albums/size lookups key off it). A full batch wizard (folder
// matching, multi-select relink) is deferred - it needs a store API.
async function relinkMedia(m) {
  if (!m) return;
  const paths = await window.api.openMediaDialog();
  if (!paths.length) return; // cancelled
  const p = paths[0];
  try {
    const info = await window.api.probe(p);
    if (!info || (info.kind && m.kind && info.kind !== m.kind)) {
      toast(t('relink.kindmismatch', { kind: info && info.kind ? info.kind : t('relink.kind.unknown'), name: m.name, want: m.kind }), 'warn', 5200);
      return;
    }
    pushHistory(); // ONE undo step (house bulk pattern - no store rename API)
    m.path = (info.path || p);
    m.duration = info.duration;
    m.width = info.width;
    m.height = info.height;
    m.fps = info.fps;
    m.hasVideo = info.hasVideo;
    m.hasAudio = info.hasAudio;
    m.thumbUrl = null; // the old thumb is stale; regenerate below
    state.dirty = true;
    emit('media');
    generateThumb(m);
    toast(t('relink.done', { name: m.name }), 'good', 4200);
    setStatus(t('relink.status', { name: m.name, path: p }));
    await runDiskScan(); // the report refreshes from the new path
  } catch (e) {
    toast(t('relink.probefailed', { message: String((e && e.message) || e).slice(0, 160) }), 'bad', 5200);
  }
}

function selectOrphanedMedia() {
  if (!diskReport) { toast(t('disk.rescan.first'), 'warn'); return; }
  mediaSelection.clear();
  for (const r of diskReport.rows) {
    if (!r.usedByClips && r.mediaId && getMedia(r.mediaId)) mediaSelection.add(r.mediaId);
  }
  const n = mediaSelection.size;
  $('disk-modal').classList.add('hidden');
  switchTab('media');
  renderMediaBin();
  toast(n
    ? t('disk.orphan.selected', { n })
    : t('disk.orphan.none'), n ? 'good' : 'info', 4200);
  setStatus(n ? t('disk.orphan.status', { n }) : t('disk.orphan.status.none'));
}

function wireDiskReport() {
  $('btn-disk').addEventListener('click', openDiskReport);
  $('dk-close').addEventListener('click', () => $('disk-modal').classList.add('hidden'));
  $('dk-done').addEventListener('click', () => $('disk-modal').classList.add('hidden'));
  $('dk-refresh').addEventListener('click', runDiskScan);
  $('dk-select-orphans').addEventListener('click', selectOrphanedMedia);
  $('dk-sort').addEventListener('change', () => {
    diskSort = $('dk-sort').value;
    renderDiskReport();
  });
  for (const [id, filter] of [['dk-f-all', 'all'], ['dk-f-used', 'used'], ['dk-f-orphan', 'orphan'], ['dk-f-missing', 'missing']]) {
    $(id).addEventListener('click', () => {
      diskFilter = filter;
      for (const other of ['dk-f-all', 'dk-f-used', 'dk-f-orphan', 'dk-f-missing']) {
        $(other).classList.toggle('active', other === id);
      }
      renderDiskReport();
    });
  }
}

// ---------- 🔗 batch relink wizard (Sprint 26C, task-58) ----------
// The S18-B disk report relinks ONE missing media inline (relinkMedia above -
// pushHistory + direct patch + emit, no store API existed then). S26-C adds
// the batch wizard that note deferred, now that store.js has the relink API
// (relinkMediaBatch - ONE history step for the whole batch).
//
// PLACEMENT (house decision, documented): the trigger button rides the disk
// report's action row, appended at wire time (index.html is out of this task's
// write scope - the runtime rename-dialog JS-built-DOM precedent). The dialog
// itself is JS-built at boot (buildRelinkBatchDialog) and wired BEFORE
// wireModalFocus() in boot(), so the S19-B focus manager adopts the root
// (focus-in / Tab trap / restore) exactly like the runtime rename dialog.
//
// MISSING LIST (documented reuse): a fresh scan reuses the disk-usage IPC via
// runDiskScan() - the SAME mediaorg diskReportRows math the disk report
// renders. Rows with sizeBytes null are the missing set; there is no second
// detection path.
//
// KIND-MATCHED SUGGESTIONS (documented): each row shows its kind badge + the
// original extension it wants; a pick is pre-checked client-side against
// store.js MEDIA_KIND_EXTS (single source of truth), then re-checked by the
// media:probe IPC ({path, kind}) and by relinkMediaBatch at apply time. The
// native picker (window.api.openMediaDialog) filters to MEDIA_EXTS; a per-row
// extension filter would need a new dialog IPC (out of scope) - the triple
// check below is the kind match.
//
// FLOW: pick per row -> Apply all probes each pick (window.api.mediaProbe,
// timeout-bounded in main) -> ONE relinkMediaBatch call (ONE undo step) ->
// per-row result toasts + summary -> stale thumbs regenerate -> fresh disk
// scan re-renders the list. CANCEL-SAFE: nothing touches the store until
// Apply, and close/cancel are disabled mid-apply so the dialog is never torn
// down while the batch runs (Esc rides the wireKeys sweep via
// closeRelinkBatch). The display name, tags and albums stay with the media
// (the relinkMedia precedent: everything keys off the media entry).
// Sprint 56B (task-99): `mode` is 'disk' (the S26-C missing-file scan) or
// 'placeholder' (a fresh "new from template" project's path:'' media rows -
// same rows/pick/probe/relinkMediaBatch machinery, no disk scan).
let relinkBatchDlg = null; // { root, title, closeBtn, hint, status, list, applyBtn, cancelBtn, rows, lastMissing, applying, mode }

function relinkKindBadge(kind) {
  if (kind === 'audio') return 'AUDIO';
  if (kind === 'image') return 'IMAGE';
  return 'VIDEO';
}

// Extension of a path (lowercased, leading dot; '' when none) - the store's
// relinkExtname rule, local copy (the store does not export it).
function relinkExtOf(p) {
  const s = String(p);
  const i = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'));
  const base = i >= 0 ? s.slice(i + 1) : s;
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot).toLowerCase() : '';
}

// kind of a path by extension (inverse of store MEDIA_KIND_EXTS; null when
// unknown - the kindmismatch toast then says "unknown", relinkMedia precedent)
function relinkKindOfExt(p) {
  const e = relinkExtOf(p);
  for (const kind of Object.keys(MEDIA_KIND_EXTS)) {
    if (MEDIA_KIND_EXTS[kind].includes(e)) return kind;
  }
  return null;
}

function buildRelinkBatchDialog() {
  const root = document.createElement('div');
  root.id = 'relink-batch-modal';
  root.className = 'modal hidden';
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');

  const box = document.createElement('div');
  box.className = 'modal-box wide';

  const titleRow = document.createElement('div');
  titleRow.className = 'modal-title';
  const title = document.createElement('span');
  title.id = 'relink-batch-title';
  const closeBtn = document.createElement('button');
  closeBtn.id = 'relink-batch-close';
  closeBtn.className = 'mini close';
  closeBtn.type = 'button';
  closeBtn.textContent = '✕';
  titleRow.append(title, closeBtn);

  const body = document.createElement('div');
  body.className = 'modal-body dk-body';
  const hint = document.createElement('div');
  hint.className = 'export-hint';
  hint.id = 'relink-batch-hint';
  const status = document.createElement('div');
  status.className = 'export-summary';
  status.id = 'relink-batch-status';
  status.setAttribute('aria-live', 'polite');
  const list = document.createElement('div');
  list.id = 'relink-batch-list';
  list.className = 'dk-table'; // the disk report's row grid + scroll box
  list.setAttribute('role', 'list');
  body.append(hint, status, list);

  const actions = document.createElement('div');
  actions.className = 'modal-actions';
  const cancelBtn = document.createElement('button');
  cancelBtn.id = 'relink-batch-cancel';
  cancelBtn.className = 'tbtn';
  cancelBtn.type = 'button';
  const applyBtn = document.createElement('button');
  applyBtn.id = 'relink-batch-apply';
  applyBtn.className = 'tbtn accent';
  applyBtn.type = 'button';
  applyBtn.setAttribute('data-autofocus', '');
  actions.append(cancelBtn, applyBtn);

  box.append(titleRow, body, actions);
  root.appendChild(box);
  document.body.appendChild(root);

  relinkBatchDlg = { root, title, closeBtn, hint, status, list, applyBtn, cancelBtn, rows: [], lastMissing: [], applying: false, mode: 'disk' };

  closeBtn.addEventListener('click', closeRelinkBatch);
  cancelBtn.addEventListener('click', closeRelinkBatch);
  applyBtn.addEventListener('click', applyRelinkBatch);
}

function updateRelinkBatchApplyLabel() {
  const d = relinkBatchDlg;
  if (!d) return;
  const n = d.rows.filter(r => r.picked).length;
  d.applyBtn.textContent = n === 1 ? t('relink.batch.apply.one') : t('relink.batch.apply.many', { n });
  // cancel-safety chrome: mid-apply the dialog cannot be dismissed or re-picked
  d.applyBtn.disabled = d.applying;
  d.cancelBtn.disabled = d.applying;
  d.closeBtn.disabled = d.applying;
}

function renderRelinkBatchChrome() {
  const d = relinkBatchDlg;
  if (!d) return;
  d.title.textContent = t('relink.batch.title');
  d.hint.textContent = t('relink.batch.intro');
  d.closeBtn.setAttribute('aria-label', t('relink.batch.close.aria'));
  d.closeBtn.title = t('relink.batch.close.title');
  d.cancelBtn.textContent = t('relink.batch.cancel');
  updateRelinkBatchApplyLabel();
}

// Render the missing-media rows. `missing` is the filtered diskReport row set
// ({mediaId, name, clipCount} shape). Picks survive a re-render (locale
// switch) via the mediaId-keyed previous-state map.
function renderRelinkBatchList(missing) {
  const d = relinkBatchDlg;
  if (!d) return;
  d.lastMissing = Array.isArray(missing) ? missing : [];
  const prev = new Map(d.rows.map(r => [r.mediaId, r]));
  d.list.textContent = '';
  if (!d.lastMissing.length) {
    const empty = document.createElement('div');
    empty.className = 'export-hint';
    empty.textContent = t('relink.batch.empty');
    d.list.appendChild(empty);
    d.rows = [];
    return;
  }
  // header: visual scaffolding (S19-B pattern - rows carry composed aria-labels)
  const head = document.createElement('div');
  head.className = 'dk-row dk-head';
  head.setAttribute('aria-hidden', 'true');
  for (const [cls, label] of [
    ['dk-c-name', t('disk.col.name')], ['dk-c-size', t('relink.batch.col.kind')],
    ['dk-c-used', t('relink.batch.col.sel')], ['dk-c-clips', t('disk.col.clips')], ['dk-c-act', '']
  ]) {
    const cell = document.createElement('span');
    cell.className = cls;
    cell.textContent = label;
    head.appendChild(cell);
  }
  d.list.appendChild(head);
  d.rows = [];
  for (const r of d.lastMissing) {
    const media = getMedia(r.mediaId);
    if (!media) continue; // pruned while the dialog was open (defensive)
    const row = document.createElement('div');
    row.className = 'dk-row';
    row.setAttribute('role', 'listitem'); // #relink-batch-list is role="list"
    row.setAttribute('aria-label', t('relink.batch.row.aria', {
      name: media.name,
      kind: relinkKindBadge(media.kind),
      clips: r.clipCount === 1 ? t('disk.row.clip.one') : t('disk.row.clip.many', { n: r.clipCount })
    }));
    const nameCell = document.createElement('span');
    nameCell.className = 'dk-c-name';
    nameCell.textContent = media.name;
    nameCell.title = media.path; // the recorded (missing) path until a pick
    const kindCell = document.createElement('span');
    kindCell.className = 'dk-c-size';
    const origExt = relinkExtOf(media.path);
    kindCell.textContent = `${relinkKindBadge(media.kind)} · ${origExt || '?'}`;
    kindCell.title = t('relink.batch.wants.title');
    const selCell = document.createElement('span');
    selCell.className = 'dk-c-used';
    selCell.textContent = t('relink.batch.sel.no');
    const clipsCell = document.createElement('span');
    clipsCell.className = 'dk-c-clips';
    clipsCell.textContent = String(r.clipCount);
    const act = document.createElement('span');
    act.className = 'dk-c-act';
    const pickBtn = document.createElement('button');
    pickBtn.className = 'mini pill';
    pickBtn.type = 'button';
    pickBtn.textContent = t('relink.batch.pick');
    pickBtn.title = t('relink.batch.pick.title', { name: media.name, kind: media.kind });
    pickBtn.disabled = d.applying;
    const st = { mediaId: r.mediaId, media, clipCount: r.clipCount, picked: null, nameCell, selCell, pickBtn };
    pickBtn.addEventListener('click', () => pickRelinkTarget(st));
    act.appendChild(pickBtn);
    row.append(nameCell, kindCell, selCell, clipsCell, act);
    d.list.appendChild(row);
    const before = prev.get(r.mediaId);
    if (before && before.picked) { st.picked = before.picked; applyRelinkRowPick(st); }
    d.rows.push(st);
  }
}

function applyRelinkRowPick(st) {
  st.selCell.textContent = t('relink.batch.sel.yes');
  st.nameCell.title = st.picked; // preview: the replacement path
}

// Per-row file picker: the established window.api.openMediaDialog pattern
// (relinkMedia uses it too). The native dialog multi-selects, so the FIRST
// path wins; a kind-mismatched pick is rejected here (client pre-check) and
// re-checked by media:probe + relinkMediaBatch downstream.
async function pickRelinkTarget(st) {
  const d = relinkBatchDlg;
  if (!d || d.applying) return;
  const paths = await window.api.openMediaDialog();
  if (!paths.length) return; // cancelled
  const p = paths[0];
  const exts = MEDIA_KIND_EXTS[st.media.kind];
  if (exts && !exts.includes(relinkExtOf(p))) {
    toast(t('relink.kindmismatch', {
      kind: relinkKindOfExt(p) || t('relink.kind.unknown'),
      name: st.media.name, want: st.media.kind
    }), 'warn', 5200);
    return; // keep the dialog open; the row keeps its previous pick
  }
  st.picked = p;
  applyRelinkRowPick(st);
  updateRelinkBatchApplyLabel();
}

async function openRelinkBatch() {
  if (!state.project || !relinkBatchDlg) return;
  const d = relinkBatchDlg;
  d.applying = false;
  d.rows = [];
  d.root.setAttribute('aria-label', t('relink.batch.title'));
  d.root.classList.remove('hidden');
  renderRelinkBatchChrome();
  // Sprint 56B (task-99): placeholder media (path:'', the template relink
  // marker) ride this dialog directly - a fresh "new from template" project
  // has nothing on disk yet, so the disk scan would only report "unsaved".
  // The placeholder rows reuse the SAME row/pick/probe/relinkMediaBatch
  // machinery (one pick per row, ONE undo step for the whole batch).
  const phRows = templatePlaceholderRows();
  if (phRows.length) {
    d.mode = 'placeholder';
    d.hint.textContent = t('relink.batch.placeholder.intro');
    d.status.textContent = '';
    renderRelinkBatchList(phRows);
    updateRelinkBatchApplyLabel();
    return;
  }
  d.mode = 'disk';
  d.status.textContent = t('relink.batch.scanning');
  d.list.textContent = '';
  updateRelinkBatchApplyLabel();
  // Fresh scan via the disk-usage IPC (documented reuse). An unsaved project
  // has nothing on disk yet - the disk report's hint says exactly that.
  if (!state.currentFile) {
    d.status.textContent = '';
    const hintEl = document.createElement('div');
    hintEl.className = 'export-hint';
    hintEl.textContent = t('disk.unsaved.hint');
    d.list.appendChild(hintEl);
    d.lastMissing = [];
    return;
  }
  await runDiskScan(); // sets diskReport (null on failure) + renders the disk table
  if (!diskReport) {
    d.status.textContent = '';
    d.lastMissing = [];
    const el = document.createElement('div');
    el.className = 'export-hint';
    el.textContent = t('relink.batch.scanfailed');
    d.list.appendChild(el);
    return;
  }
  d.status.textContent = '';
  renderRelinkBatchList(diskReport.rows.filter(r => r.sizeBytes === null && r.mediaId && getMedia(r.mediaId)));
}

// Apply all: probe each pick -> ONE relinkMediaBatch (ONE undo step) ->
// per-row result toasts -> thumbs + fresh scan. Never throws at file level
// (mediaProbe never does); a transport failure lands in the per-row catch.
async function applyRelinkBatch() {
  const d = relinkBatchDlg;
  if (!d || d.applying) return;
  const picks = d.rows.filter(r => r.picked);
  if (!picks.length) { toast(t('relink.batch.nopicks'), 'warn'); return; }
  d.applying = true;
  updateRelinkBatchApplyLabel();
  for (const r of d.rows) r.pickBtn.disabled = true;
  // wasSame flags a pick that equals the recorded path BEFORE the batch: such
  // an entry skips in relinkMediaBatch (no-op policy), so it must not count
  // as applied even though the paths read equal afterwards.
  const norm = (p) => String(p || '').replace(/[\\/]+/g, '/').toLowerCase();
  for (const r of picks) r.wasSame = norm(r.media.path) === norm(r.picked);
  const entries = [];
  let failed = 0;
  let done = 0;
  for (const r of picks) {
    d.status.textContent = t('relink.batch.progress', { done, total: picks.length });
    done++;
    try {
      const info = await window.api.mediaProbe({ path: r.picked, kind: r.media.kind });
      if (!info || info.exists !== true) {
        failed++;
        toast(t('relink.batch.rowfail', { name: r.media.name, reason: t('relink.batch.row.missing') }), 'bad', 5200);
        continue;
      }
      if (info.isMedia !== true) {
        failed++;
        toast(t('relink.batch.rowfail', { name: r.media.name, reason: t('relink.batch.row.kind', { want: r.media.kind }) }), 'bad', 5200);
        continue;
      }
      if (info.error) {
        failed++;
        toast(t('relink.batch.rowfail', { name: r.media.name, reason: String(info.error).slice(0, 160) }), 'bad', 5200);
        continue;
      }
      entries.push({
        mediaId: r.mediaId, path: r.picked,
        meta: {
          duration: info.duration, width: info.width, height: info.height, fps: info.fps,
          hasVideo: info.hasVideo, hasAudio: info.hasAudio
        }
      });
    } catch (e) {
      failed++;
      toast(t('relink.batch.rowfail', { name: r.media.name, reason: t('relink.batch.row.probe') }), 'bad', 5200);
    }
  }
  d.status.textContent = t('relink.batch.applying');
  const res = relinkMediaBatch(entries); // ONE history step for the whole batch
  // per-row results: applied = probed OK AND the store actually changed it
  const appliedIds = new Set();
  for (const r of picks) {
    if (!r.wasSame && entries.some(e => e.mediaId === r.mediaId) && getMedia(r.mediaId)) {
      appliedIds.add(r.mediaId);
      toast(t('relink.done', { name: r.media.name }), 'good', 4200);
    } else {
      toast(t('relink.batch.rowskipped', { name: r.media.name }), 'info', 4200);
    }
  }
  // stale thumbs: regenerate for every applied media (relinkMedia precedent)
  for (const id of appliedIds) {
    const m = getMedia(id);
    if (m) generateThumb(m);
  }
  const skippedTotal = res.skipped + failed;
  d.status.textContent = '';
  toast(t('relink.batch.done', { applied: res.applied, skipped: skippedTotal }), res.applied ? 'good' : 'info', 5200);
  setStatus(t('relink.batch.status', { applied: res.applied, skipped: skippedTotal }));
  d.applying = false;
  if (d.mode === 'placeholder') {
    // Sprint 56B: placeholder mode re-lists what STILL needs a file (relinked
    // rows now carry real paths; the list empties to the "no missing" message).
    // No disk scan: a fresh template project has no file yet.
    renderRelinkBatchList(templatePlaceholderRows());
  } else {
    // fresh scan: the report (and this dialog) reflect the new paths. A failed
    // re-scan (diskReport null) leaves the pre-apply list on screen - the disk
    // report's own status line carries the error.
    await runDiskScan();
    if (diskReport) {
      renderRelinkBatchList(diskReport.rows.filter(r => r.sizeBytes === null && r.mediaId && getMedia(r.mediaId)));
    }
  }
  updateRelinkBatchApplyLabel();
}

function closeRelinkBatch() {
  const d = relinkBatchDlg;
  if (!d) return;
  // cancel-safe: the batch is atomic once started - never tear the dialog
  // down mid-run (the chrome disables close/cancel while applying anyway).
  if (d.applying) return;
  d.root.classList.add('hidden');
}

function wireRelinkBatch() {
  buildRelinkBatchDialog(); // BEFORE wireModalFocus() in boot() - S19-B adoption
  // Trigger placement (documented above): the disk report's action row.
  // Appended at wire time (index.html out of scope); data-i18n keeps the
  // label in sync - applyLocaleDom() queries the LIVE DOM on locale change.
  const actions = document.querySelector('#disk-modal .modal-actions');
  if (actions) {
    const btn = document.createElement('button');
    btn.id = 'dk-relink-batch';
    btn.className = 'tbtn';
    btn.type = 'button';
    btn.setAttribute('data-i18n', 'relink.batch.button');
    btn.setAttribute('data-i18n-title', 'relink.batch.button.title');
    btn.textContent = t('relink.batch.button');
    btn.title = t('relink.batch.button.title');
    btn.addEventListener('click', openRelinkBatch);
    actions.insertBefore(btn, actions.firstChild);
  }
}

// ---------- 🩺 project health (Sprint 27, task-59) ----------
// Research signal N20: performance on 1h+ recordings is the top power-user
// complaint. This surface is the one-scan answer: media footprint, proxy
// coverage, transcript scale, timeline load and project file size, each with
// an ok/warn/fail chip and a pointer at the surface that fixes it.
//
// PLACEMENT (house decision, documented - the task-58 precedent): the trigger
// button "🩺 Project health" rides the disk report's action row, appended at
// wire time (index.html is out of this task's write scope), next to the batch
// relink button. The dialog itself is JS-built at boot (buildProjectHealthDialog)
// and wired BEFORE wireModalFocus() in boot(), so the S19-B focus manager
// adopts the root (focus-in / Tab trap / restore) exactly like the runtime
// rename + relink-batch dialogs. A help-modal row (media group) documents the
// route; the ?dev=1 hook exposes openProjectHealth/closeProjectHealth.
//
// DATA (documented assembly):
//   - media footprint: the EXISTING disk-usage IPC (window.api.diskUsage - the
//     same call runDiskScan makes) + diskSizesFromFiles; the math itself lives
//     in mediaorg.js projectHealthReport (the S18-B diskReportRows family).
//     An unsaved project has no file to stat -> the section reads "not
//     measured" with the disk report's own hint (disk.unsaved.hint precedent).
//   - proxy coverage: store.js's registry is SESSION-ONLY and exposes
//     getProxyPath(mediaId) (no enumeration API - store.js is out of scope),
//     so the caller iterates the video media (ensureProxy's own rule:
//     hasVideo && kind !== 'image') and passes {proxied, total} in. The gap
//     (no registry enumeration) is documented here, not papered over.
//   - transcript scale: wordCount approximated WITHOUT building the full
//     transcript model (the model truncates at MAX_TRANSCRIPT_WORDS and maps
//     clips; a health scan must stay cheap): cue.words length when present,
//     else tokenizeCue(cue.text) - the model's own tokenizer. Junk cues are
//     skipped; the count may differ from the model by the model's window
//     validation (an acceptable health-indicator approximation).
//   - timeline load: allClips().length; the tier expectation rides
//     HEALTH_THRESHOLDS (the timeline.js LOD 400/1500 mirror, pinned in
//     tests/mediaorg.test.mjs).
//   - save size: the EXACT save payload shape (timeline.js serializeProject:
//     pretty-printed {format, version, project} minus the thumb scratch keys),
//     UTF-8 byte length via TextEncoder - the same JSON.stringify the save
//     path pays, so the number is the save-time predictor.
//
// STYLING (documented): style.css is out of this task's write scope, so the
// rows/chips mirror the existing tokens inline (.vs-row/.sg-row geometry +
// the .dk-chip color language: mint=ok, butter=warn, red=fail). No new CSS.
//
// LOCALE: chrome labels ride data-i18n (the applyLocaleDom live-DOM walker);
// the dynamic section list re-renders from the last report on locale change
// (the transcript modal's onLocaleChange precedent). Engine diagnostics
// (report detail + warnings) render verbatim - the house engine-diagnostics
// pattern (S22 transcript warnings toast verbatim).
let healthDlg = null;      // { root, title, closeBtn, intro, status, list, rerunBtn, diskBtn, versionsBtn }
let healthLast = null;     // last projectHealthReport result (null = not scanned)
let healthCtx = { unsaved: false, scanFailed: false }; // last scan's media-scan state (re-render key)

// video media = ensureProxy's own rule (store.js): hasVideo && kind !== 'image'
function healthVideoMedia() {
  const list = (state.project && Array.isArray(state.project.media)) ? state.project.media : [];
  return list.filter(m => m && typeof m === 'object' && m.hasVideo && m.kind !== 'image');
}

function healthProxyCoverage() {
  const videos = healthVideoMedia();
  let proxied = 0;
  for (const m of videos) if (getProxyPath(m.id)) proxied++;
  return { proxied, total: videos.length };
}

function healthWordCount() {
  const cues = (state.project && Array.isArray(state.project.subtitles)) ? state.project.subtitles : [];
  let n = 0;
  for (const cue of cues) {
    if (!cue || typeof cue !== 'object') continue;
    if (Array.isArray(cue.words) && cue.words.length) { n += cue.words.length; continue; }
    n += tokenizeCue(typeof cue.text === 'string' ? cue.text : '').length;
  }
  return n;
}

function healthProjectBytes() {
  // serializeProject(): { format, version, project } pretty-printed with the
  // _thumb* scratch keys stripped - the exact bytes the save path writes.
  const s = serializeProject();
  return new TextEncoder().encode(s).length;
}

function buildProjectHealthDialog() {
  const root = document.createElement('div');
  root.id = 'project-health-modal';
  root.className = 'modal hidden';
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');

  const box = document.createElement('div');
  box.className = 'modal-box wide';

  const titleRow = document.createElement('div');
  titleRow.className = 'modal-title';
  const title = document.createElement('span');
  title.id = 'project-health-title';
  const closeBtn = document.createElement('button');
  closeBtn.id = 'project-health-close';
  closeBtn.className = 'mini close';
  closeBtn.type = 'button';
  closeBtn.textContent = '✕';
  titleRow.append(title, closeBtn);

  const body = document.createElement('div');
  body.className = 'modal-body dk-body';
  const intro = document.createElement('div');
  intro.className = 'export-hint';
  intro.id = 'project-health-intro';
  const status = document.createElement('div');
  status.className = 'export-summary';
  status.id = 'project-health-status';
  status.setAttribute('aria-live', 'polite');
  const list = document.createElement('div');
  list.id = 'project-health-list';
  list.style.display = 'flex';
  list.style.flexDirection = 'column';
  list.style.gap = '6px';
  body.append(intro, status, list);

  const actions = document.createElement('div');
  actions.className = 'modal-actions';
  const rerunBtn = document.createElement('button');
  rerunBtn.id = 'project-health-rerun';
  rerunBtn.className = 'tbtn';
  rerunBtn.type = 'button';
  rerunBtn.setAttribute('data-autofocus', '');
  const diskBtn = document.createElement('button');
  diskBtn.id = 'project-health-disk';
  diskBtn.className = 'tbtn';
  diskBtn.type = 'button';
  const versionsBtn = document.createElement('button');
  versionsBtn.id = 'project-health-versions';
  versionsBtn.className = 'tbtn';
  versionsBtn.type = 'button';
  actions.append(rerunBtn, diskBtn, versionsBtn);

  box.append(titleRow, body, actions);
  root.appendChild(box);
  document.body.appendChild(root);

  healthDlg = { root, title, closeBtn, intro, status, list, rerunBtn, diskBtn, versionsBtn };

  closeBtn.addEventListener('click', closeProjectHealth);
  rerunBtn.addEventListener('click', runProjectHealthScan);
  diskBtn.addEventListener('click', () => { closeProjectHealth(); openDiskReport(); });
  versionsBtn.addEventListener('click', () => { closeProjectHealth(); openVersions(); });
}

function renderProjectHealthChrome() {
  const d = healthDlg;
  if (!d) return;
  d.title.textContent = t('health.title');
  d.title.setAttribute('data-i18n', 'health.title');
  d.closeBtn.setAttribute('aria-label', t('health.close.aria'));
  d.closeBtn.setAttribute('data-i18n-aria', 'health.close.aria');
  d.closeBtn.title = t('health.close.title');
  d.closeBtn.setAttribute('data-i18n-title', 'health.close.title');
  d.intro.textContent = t('health.intro');
  d.intro.setAttribute('data-i18n', 'health.intro');
  d.rerunBtn.textContent = t('health.rerun');
  d.rerunBtn.setAttribute('data-i18n', 'health.rerun');
  d.rerunBtn.title = t('health.rerun.title');
  d.rerunBtn.setAttribute('data-i18n-title', 'health.rerun.title');
  d.diskBtn.textContent = t('health.open.disk');
  d.diskBtn.setAttribute('data-i18n', 'health.open.disk');
  d.diskBtn.title = t('health.open.disk.title');
  d.diskBtn.setAttribute('data-i18n-title', 'health.open.disk.title');
  d.versionsBtn.textContent = t('health.open.versions');
  d.versionsBtn.setAttribute('data-i18n', 'health.open.versions');
  d.versionsBtn.title = t('health.open.versions.title');
  d.versionsBtn.setAttribute('data-i18n-title', 'health.open.versions.title');
}

// Chip colors: the .dk-chip color language (mint=ok via .dk-c-used's green,
// butter=warn, red=fail). S51 (task-89, the S46 follow-up ticket #1): the
// inks used to be hardcoded here (#2E7D6B / #9A6B00 / #C0392B) and failed
// WCAG AA on their pastel grounds (ok 4.32 on mint-100, warn 4.27 on
// butter-100, fail 4.49 on #FFE3E3). They ride the --nc-status-* CSS tokens
// now (darkened LIGHTNESS-only, hue-locked - the S46 stance; >=4.5 on every
// real surface incl. the blush-50 detail rows below and white .dk-c-used).
// The ui-wiring pin recomputes the ratios from the shipped CSS + this block.
const HEALTH_CHIP_STYLE = {
  ok: { color: 'var(--nc-status-ok)', background: 'var(--mint-100)' },
  warn: { color: 'var(--nc-status-warn)', background: 'var(--butter-100)' },
  fail: { color: 'var(--nc-status-fail)', background: '#FFE3E3' }
};
const HEALTH_ROW_STYLE = 'display:flex;align-items:center;gap:9px;flex-wrap:wrap;'
  + 'padding:8px 11px;background:var(--blush-50);border:1.5px solid var(--nc-border);'
  + 'border-radius:var(--r-sm);';

function healthSectionLabel(id) {
  return t(`health.section.${id}`); // the five ids are pinned by the report shape
}

function healthSectionValueText(sec) {
  if (!sec.value) return null; // not measured (the caller renders its note)
  if (sec.id === 'media') {
    return t('health.value.media', {
      total: formatBytes(sec.value.totalBytes),
      orphan: formatBytes(sec.value.orphanBytes),
      missing: sec.value.missingCount
    });
  }
  if (sec.id === 'proxy') return t('health.value.proxy', { proxied: sec.value.proxied, total: sec.value.total });
  if (sec.id === 'transcript') return t('health.value.transcript', { n: sec.value.wordCount });
  if (sec.id === 'timeline') return t('health.value.timeline', { n: sec.value.clipCount, tier: sec.value.tier });
  if (sec.id === 'save') return t('health.value.save', { size: formatBytes(sec.value.projectBytes) });
  return null;
}

function renderProjectHealth(report, ctx) {
  const d = healthDlg;
  if (!d || !report || !Array.isArray(report.sections)) return;
  d.list.textContent = '';
  const sectionsBox = document.createElement('div');
  sectionsBox.setAttribute('role', 'list');
  sectionsBox.style.display = 'flex';
  sectionsBox.style.flexDirection = 'column';
  sectionsBox.style.gap = '6px';
  d.list.appendChild(sectionsBox);
  for (const sec of report.sections) {
    const row = document.createElement('div');
    row.setAttribute('style', HEALTH_ROW_STYLE);
    row.setAttribute('role', 'listitem'); // sections box above is role="list"
    const status = (sec.status === 'warn' || sec.status === 'fail') ? sec.status : 'ok';
    const chip = document.createElement('span');
    chip.className = 'dk-chip';
    chip.setAttribute('style', 'font-size:9.5px;font-weight:800;border-radius:var(--r-pill);padding:2px 8px;white-space:nowrap;');
    Object.assign(chip.style, HEALTH_CHIP_STYLE[status]);
    chip.textContent = t(`health.status.${status}`);
    const label = document.createElement('span');
    label.style.fontWeight = '800';
    label.textContent = healthSectionLabel(sec.id);
    row.append(chip, label);
    const valueText = healthSectionValueText(sec);
    if (valueText !== null) {
      const value = document.createElement('span');
      value.style.color = 'var(--nc-text-soft)';
      value.style.fontVariantNumeric = 'tabular-nums';
      value.textContent = valueText;
      row.appendChild(value);
    } else if (sec.id === 'media') {
      // the not-measured media section names the reason (documented assembly)
      const note = document.createElement('span');
      note.style.color = 'var(--nc-text-muted)';
      note.textContent = ctx.scanFailed ? t('health.media.scanfailed')
        : ctx.unsaved ? t('health.media.noscan') : t('health.notmeasured');
      row.appendChild(note);
    } else {
      const note = document.createElement('span');
      note.style.color = 'var(--nc-text-muted)';
      note.textContent = t('health.notmeasured');
      row.appendChild(note);
    }
    if (sec.detail) {
      const detail = document.createElement('div');
      detail.style.flexBasis = '100%';
      detail.style.fontSize = '11px';
      detail.style.color = status === 'ok' ? 'var(--nc-text-muted)' : HEALTH_CHIP_STYLE[status].color;
      detail.textContent = sec.detail;
      row.appendChild(detail);
    }
    sectionsBox.appendChild(row);
  }
  // engine diagnostics (verbatim - the house engine-diagnostics pattern),
  // rendered OUTSIDE the role="list" sections box
  const warns = Array.isArray(report.warnings) ? report.warnings : [];
  if (warns.length) {
    const title = document.createElement('div');
    title.style.fontWeight = '800';
    title.style.fontSize = '11px';
    title.style.color = 'var(--nc-text-muted)';
    title.style.textTransform = 'uppercase';
    title.textContent = t('health.warnings.title');
    d.list.appendChild(title);
    for (const w of warns) {
      const line = document.createElement('div');
      line.style.fontSize = '11.5px';
      line.style.color = 'var(--nc-status-warn)'; // S51: token ink (the hardcoded #9A6B00 failed AA)
      line.textContent = w;
      d.list.appendChild(line);
    }
  }
}

async function runProjectHealthScan() {
  const d = healthDlg;
  if (!d || !state.project) return;
  const t0 = performance.now();
  d.status.textContent = t('health.scanning');
  d.list.textContent = '';
  // 1. media sizes via the EXISTING disk-usage IPC (documented reuse - the
  //    same call runDiskScan makes; the math rides mediaorg projectHealthReport)
  let sizes = null;
  let scanFailed = false;
  const unsaved = !state.currentFile;
  if (!unsaved) {
    try {
      const res = await window.api.diskUsage(state.currentFile);
      sizes = diskSizesFromFiles(res && res.files);
    } catch (e) {
      scanFailed = true;
    }
  }
  healthCtx = { unsaved, scanFailed };
  // 2. assemble the pure report (all five sections measured or documented gaps)
  const report = projectHealthReport(state.project, {
    mediaSizes: sizes,
    proxyCoverage: healthProxyCoverage(),
    clipCount: allClips().length,
    wordCount: healthWordCount(),
    projectBytes: healthProjectBytes()
  });
  healthLast = report;
  // 3. render + report the wall time (the <2s-on-1000-clips acceptance rides
  //    this number; the disk IPC is the only I/O and it is the disk report's own)
  const ms = Math.round(performance.now() - t0);
  d.status.textContent = t('health.rendered', { ms });
  renderProjectHealth(report, healthCtx);
}

async function openProjectHealth() {
  if (!state.project || !healthDlg) return;
  const d = healthDlg;
  d.root.setAttribute('aria-label', t('health.title'));
  d.root.classList.remove('hidden');
  renderProjectHealthChrome();
  await runProjectHealthScan();
}

function closeProjectHealth() {
  const d = healthDlg;
  if (!d) return;
  d.root.classList.add('hidden');
}

function wireProjectHealth() {
  buildProjectHealthDialog(); // BEFORE wireModalFocus() in boot() - S19-B adoption
  // Trigger placement (documented above): the disk report's action row, next
  // to the batch relink button (task-58 precedent - index.html out of scope).
  // Appended at wire time; data-i18n keeps the label in sync - applyLocaleDom()
  // queries the LIVE DOM on locale change.
  const actions = document.querySelector('#disk-modal .modal-actions');
  if (actions) {
    const btn = document.createElement('button');
    btn.id = 'dk-project-health';
    btn.className = 'tbtn';
    btn.type = 'button';
    btn.setAttribute('data-i18n', 'health.button');
    btn.setAttribute('data-i18n-title', 'health.button.title');
    btn.textContent = t('health.button');
    btn.title = t('health.button.title');
    btn.addEventListener('click', openProjectHealth);
    actions.insertBefore(btn, actions.firstChild);
  }
  // locale switch: the t()-driven chrome re-renders via the data-i18n walker;
  // the dynamic section list re-renders from the last report (open dialog only)
  onLocaleChange(() => {
    if (healthDlg && !healthDlg.root.classList.contains('hidden')) {
      renderProjectHealthChrome();
      if (healthLast) renderProjectHealth(healthLast, healthCtx);
      else healthDlg.status.textContent = '';
    }
  });
}

// ---------- 🕘 project versions ----------
// Lead decision (S18-B): NO manifest sidecar - a snapshot is a plain sibling
// copy whose name embeds the timestamp, and the list renders from
// snapshots() + parseSnapshotStamp(). Retention: the newest RETENTION_CAP
// (10) survive; main.js trims after every snapshot AND after the pre-restore
// safety copy (the safety copy is newest, so it always survives).
async function openVersions() {
  if (!state.project) return;
  $('vs-cap-note').textContent = t('versions.capnote', { n: RETENTION_CAP });
  $('versions-modal').classList.remove('hidden');
  await renderVersions();
}

async function renderVersions() {
  const status = $('vs-status');
  const list = $('vs-list');
  const hint = $('vs-hint');
  if (!list) return;
  list.textContent = '';
  if (!state.currentFile) {
    if (status) status.textContent = '';
    $('vs-snapshot').disabled = true;
    if (hint) {
      hint.classList.remove('hidden');
      hint.textContent = t('versions.unsaved.hint');
    }
    return;
  }
  $('vs-snapshot').disabled = false;
  if (hint) hint.classList.add('hidden');
  if (status) status.textContent = t('versions.loading');
  try {
    const res = await window.api.snapshots(state.currentFile);
    const snaps = restorePlan((res && res.snapshots) || []); // newest first
    if (status) {
      status.textContent = snaps.length
        ? ''
        : t('versions.empty');
    }
    for (const s of snaps) {
      const row = document.createElement('div');
      row.className = 'vs-row';
      row.setAttribute('role', 'listitem'); // S19-B: #vs-list is role="list"
      const info = document.createElement('div');
      info.className = 'vs-row-info';
      const line1 = document.createElement('span');
      const d = parseSnapshotStamp(s.name); // embedded stamp -> friendly date
      line1.textContent = d
        ? `🕘 ${d.toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' })}`
        : `🕘 ${s.name}`;
      const line2 = document.createElement('span');
      line2.className = 'vs-row-sub';
      line2.textContent = `${formatBytes(s.sizeBytes)} · ${s.name}`;
      info.append(line1, line2);
      row.appendChild(info);
      const restore = document.createElement('button');
      restore.className = 'mini pill';
      restore.type = 'button';
      restore.textContent = t('versions.restore');
      restore.title = t('versions.restore.title');
      restore.addEventListener('click', () => restoreSnapshotNamed(s.name));
      row.appendChild(restore);
      list.appendChild(row);
    }
  } catch (e) {
    if (status) status.textContent = t('versions.listfailed', { message: String((e && e.message) || e).slice(0, 200) });
  }
}

async function snapshotNow() {
  if (!state.currentFile) { toast(t('versions.savefirst'), 'warn'); return; }
  try {
    const res = await window.api.snapshot(state.currentFile);
    toast(t('versions.saved', { name: res.name }) + (res.deleted && res.deleted.length
      ? ' — ' + (res.deleted.length === 1
        ? t('versions.trimmed.one', { cap: RETENTION_CAP })
        : t('versions.trimmed.many', { n: res.deleted.length, cap: RETENTION_CAP }))
      : ''), 'good', 5200);
    setStatus(t('versions.savedstatus', { name: res.name }));
    await renderVersions();
  } catch (e) {
    toast(t('versions.failed', { message: String((e && e.message) || e).slice(0, 200) }), 'bad', 5200);
  }
}

async function restoreSnapshotNamed(name) {
  if (!state.currentFile) return;
  const ok = confirm(
    `Restore "${name}"?\n\n` +
    'Your CURRENT project file is snapshotted first (a safety copy - it appears in this list and counts toward the 10-snapshot cap), ' +
    'then the project file is replaced with the selected snapshot and the editor reloads it.\n\n' +
    'Unsaved in-memory changes are lost.'
  );
  if (!ok) return;
  try {
    const res = await window.api.restoreSnapshot(state.currentFile, name);
    if (res && res.safetySnapshot) {
      toast(t('versions.safety', { name: res.safetySnapshot }), 'info', 5200);
    }
    await openProjectPath(state.currentFile); // reload everything from the restored file
    await renderVersions(); // the safety copy (and the restored file's new state) show up here
    toast(t('versions.restored', { name }), 'good', 4200);
    setStatus(t('versions.restored.status', { name }));
  } catch (e) {
    toast(t('versions.restorefailed', { message: String((e && e.message) || e).slice(0, 200) }), 'bad', 6000);
  }
}

function wireVersions() {
  $('btn-versions').addEventListener('click', openVersions);
  $('vs-close').addEventListener('click', () => $('versions-modal').classList.add('hidden'));
  $('vs-done').addEventListener('click', () => $('versions-modal').classList.add('hidden'));
  $('vs-snapshot').addEventListener('click', snapshotNow);
  $('vs-refresh').addEventListener('click', renderVersions);
}

// ---------- 💡 B-roll suggestions for short shots (deliverable 5) ----------
// DOCUMENTED HEURISTIC: a "gap" is a shot or clip too short to carry the edit
// on its own, per video clip on the timeline:
//   - scene cache present for the clip's media -> shots at most sgMaxSec long
//     (shortShotIntervals, the complement of scenes.js sceneCandidates) mapped
//     onto the timeline through the FIRST clip of that media covering the shot
//     (the scene-cuts B-roll mapping pattern); a clip trimmed to a snippet of
//     a long media therefore still yields its on-screen piece;
//   - no cache for that media -> the whole clip when it is at most sgMaxSec
//     long (no ffmpeg needed - the fallback works on a fresh project).
// Suggestions: suggestBroll (video+image, rating >= 3 by default, the gap's
// own media excluded) - one click drops the pick via dropBrollAt (the
// scene-cuts B-roll lane pattern: first free video track, else a fresh
// "B-roll" track). Audio media are never gaps and never suggestions.
let sgMaxSec = 4;

function brollGapRows() {
  const targets = sceneCutVideoClips();
  const byMedia = sceneCutScenesByMedia(targets);
  const rows = [];
  for (const { clip, media } of targets) {
    const scenes = byMedia[media.id];
    if (scenes && scenes.length) {
      const mediaDur = Number(media.duration) > 0 ? Number(media.duration) : undefined;
      for (const shot of shortShotIntervals(scenes, { maxSec: sgMaxSec, mediaDuration: mediaDur })) {
        let tl = null;
        for (const { clip: c2, media: m2 } of targets) {
          if (m2.id !== media.id) continue;
          tl = mapSourceRange(c2, shot.from, shot.to);
          if (tl) break;
        }
        if (!tl) continue; // the shot was trimmed away
        rows.push({ media, tl, source: 'scene' });
      }
    } else if (Number.isFinite(Number(clip.duration)) && Number(clip.duration) <= sgMaxSec) {
      rows.push({
        media,
        tl: { from: clip.start, to: clipEnd(clip), duration: Number(clip.duration) },
        source: 'clip'
      });
    }
  }
  return rows;
}

function renderBrollSuggestions() {
  const list = $('sg-list');
  const hint = $('sg-hint');
  if (!list) return;
  list.textContent = '';
  const rows = brollGapRows();
  const fps = state.project.fps;
  if (!rows.length) {
    if (hint) {
      hint.classList.remove('hidden');
      hint.textContent = t('broll.empty.hint');
    }
    return;
  }
  if (hint) hint.classList.add('hidden');
  for (const gap of rows) {
    const row = document.createElement('div');
    row.className = 'sg-row';
    const info = document.createElement('div');
    info.className = 'sc-broll-info';
    const line1 = document.createElement('span');
    line1.textContent = t('broll.row.title', { kind: gap.source === 'scene' ? t('broll.kind.shot') : t('broll.kind.clip'), name: gap.media.name, dur: fmtDur(gap.tl.duration), tc: fmtTC(gap.tl.from, fps) });
    const line2 = document.createElement('span');
    line2.className = 'sc-broll-sub';
    line2.textContent = gap.source === 'scene'
      ? t('broll.sub.scene', { max: sgMaxSec })
      : t('broll.sub.clip', { max: sgMaxSec });
    info.append(line1, line2);
    row.appendChild(info);
    const picks = suggestBroll(state.project.media, { excludeMediaIds: [gap.media.id], limit: 3 });
    if (!picks.length) {
      const none = document.createElement('span');
      none.className = 'sc-broll-sub';
      none.textContent = t('broll.nopicks');
      row.appendChild(none);
    }
    for (const p of picks) {
      const btn = document.createElement('button');
      btn.className = 'mini pill sg-pick';
      btn.type = 'button';
      btn.textContent = `${p.kind === 'image' ? '🖼' : '🎬'} ${p.name}${clampMediaRating(p.rating) !== null ? ' ★' + clampMediaRating(p.rating) : ''}`;
      btn.title = t('broll.pick.title', { name: p.name });
      btn.addEventListener('click', () => dropBrollAt(p.id, gap.tl));
      row.appendChild(btn);
    }
    list.appendChild(row);
  }
}

// ---------- multicam (Sprint 13B: Multicam & Sync, GUI half) ----------
// The GUI half of the shipped multicam.js engine + the store.js group APIs:
// the 🎥 Multicam dialog manages angle groups, "Sync angles" decodes each
// angle's media through the SAME PCM path word timing uses (getWordAudio:
// /__media/ fetch -> decodeAudioData -> mono mixdown, cached per mediaId)
// and correlates every angle against angle[0] with correlationSync, and the
// switch-plan controls preview planAngleSwitches as ruler ticks (the
// multicam.js session cache, painted by timeline.js) and apply
// flattenMulticamPlan ops as a history-safe program rebuild.
//
// STORE-GAP DOCUMENTATION (why some writes are bulk patches, not mutators):
// The store exposes create/remove/add-angle/setGroupSwitches but NO offset
// setter, NO rename and NO bulk clip rebuild. The house pattern for a bulk
// write through a gap is timeAllCues': pushHistory() ONCE, patch state
// directly, emit('change') - one undo step, exactly what the store's own
// mutators do internally. Sync offsets + renames use it. The apply step
// mirrors store.applyAutoCutPlan's fragment strategy (first fragment keeps
// the original clip object + id so the group's angle refs stay valid, last
// fragment keeps the outgoing transition, generated fragments carry no
// keyframes) instead of calling applyAutoCutPlan, because multicam ops of
// one clip are NOT contiguous on the timeline (other angles play between
// them - the tape-pause model) and applyAutoCutPlan lays fragments
// back-to-back from a single shift. Locked tracks veto the whole apply.
//
// SPRINT 33B (task-67) ADDITIONS - the podcast auto-switch surface:
//   ⚡ Auto-switch plan  runs the S33-A audioEnergyPlan over the group's
//     program span, every angle decoded through the SAME getWordAudio PCM
//     path the sync action uses. The plan is a PROPOSAL: it lands in the
//     switch-preview session cache (the ruler-tick overlay the existing
//     controls already read/write) and is NEVER auto-applied. Both S33-A
//     engine functions return a BARE array with the warnings attached as an
//     own `warnings` property (documented S33-A quirk) - extractWarnings()
//     pulls them for the toasts.
//   🎯 Correct drift    runs the S33-A driftCorrection against angle[0]'s
//     samples; results are session-only (mcDriftResults) and rendered as an
//     old -> new + delta + confidence panel; the explicit apply writes the
//     refined offsets in ONE history step through the same bulk pattern as
//     sync (the store still exposes no offset setter - see above).
//   ✂ Apply cut plan now applies the CACHED PROPOSAL when one exists (the
//     ruler ticks the user sees are exactly what gets cut; 👁 Preview plan
//     and ⚡ Auto-switch plan are the only writers) and flattens THE PLAN
//     BEING APPLIED (a group view with switches := plan) instead of the
//     stored group.switches - the stored list can be empty (never applied
//     yet) or stale, and the applied plan is persisted on the group in the
//     same step, so flattening the stored list would desync the rebuilt
//     program from the project record.

let mcRunId = 0;                 // sync/auto/drift-run guard (superseded runs bail out)
const mcSyncResults = new Map(); // groupId -> { [clipId]: { offsetSec, confidence, ok, note? } }
const mcPlanPrefs = new Map();   // groupId -> { intervalSec, snap } (survives card re-renders)
// Sprint 33B (task-67): the drift-correction panel state (session-only, like
// mcSyncResults - the data model persists offsetSec, not confidence) and a
// snapshot of the last ⚡ run for the ?dev=1 hooks.
const mcDriftResults = new Map(); // groupId -> [{ clipId, oldOffsetSec, newOffsetSec, deltaSec, confidence, warnings }]
let mcLastAutoPlan = null;        // { groupId, plan, warnings, stats } | null

function findMcGroup(id) {
  const groups = Array.isArray(state.project.multicamGroups) ? state.project.multicamGroups : [];
  return groups.find(g => g && g.id === id) || null;
}

function mcAngleClipName(clipId) {
  const c = getClip(clipId);
  if (!c) return t('multicam.clip.missing');
  const m = getMedia(c.mediaId);
  return m ? m.name : c.id;
}

// Selected video clips in timeline order (track order, then start) - the
// group's angles follow the timeline left-to-right, which is what the user
// sees. Clips already claimed by another group are listed but excluded from
// creation (the store rejects them anyway; we surface it up front).
function mcSelectionClips() {
  const out = [];
  for (const track of state.project.tracks) {
    if (track.kind !== 'video') continue;
    for (const c of clipsSorted(track)) {
      if (!state.selection.has(c.id)) continue;
      const media = getMedia(c.mediaId);
      if (!media || media.kind === 'image') continue;
      out.push({ clip: c, media, claimed: !!getGroupForClip(c.id) });
    }
  }
  return out;
}

function renderMcSelection() {
  const sel = $('mc-selection');
  const createBtn = $('mc-create');
  const picks = mcSelectionClips();
  const free = picks.filter(p => !p.claimed);
  sel.textContent = '';
  if (!picks.length) {
    sel.textContent = t('multicam.noselection');
  } else {
    const bold = (t) => { const b = document.createElement('b'); b.textContent = t; return b; };
    sel.append(bold(free.length === 1 ? t('multicam.unclaimed.one') : t('multicam.unclaimed.many', { n: free.length })));
    if (picks.length - free.length) {
      sel.append(document.createTextNode(t('multicam.claimed', { n: picks.length - free.length })));
    }
    if (free.length) {
      sel.append(document.createTextNode(t('multicam.order')));
      sel.append(document.createTextNode(
        free.map((p, i) => `${angleBadgeLabel(i)} ${p.media.name}`).join(', ').slice(0, 200)
      ));
    }
  }
  createBtn.disabled = free.length < 2;
}

function renderMulticamGroups() {
  const host = $('mc-groups');
  const empty = $('mc-empty');
  const groups = Array.isArray(state.project.multicamGroups) ? state.project.multicamGroups : [];
  host.textContent = '';
  empty.classList.toggle('hidden', groups.length > 0);
  groups.forEach((g, gi) => host.appendChild(buildMulticamCard(g, gi)));
}

function renderMulticam() {
  renderMcSelection();
  renderMulticamGroups();
}

function buildMulticamCard(group, gIndex) {
  const color = groupColor(gIndex);
  const card = document.createElement('div');
  card.className = 'mc-card';
  card.style.setProperty('--mc-color', color);

  // ---- head: color dot, rename, angle count, delete ----
  const head = document.createElement('div');
  head.className = 'mc-card-head';
  const dot = document.createElement('span');
  dot.className = 'mc-dot';
  const nameInput = document.createElement('input');
  nameInput.type = 'text';
  nameInput.className = 'mc-rename';
  nameInput.value = group.name;
  nameInput.maxLength = MULTICAM_NAME_MAX;
  nameInput.setAttribute('aria-label', t('multicam.rename.aria', { name: group.name }));
  nameInput.addEventListener('change', () => renameMulticamGroup(group, nameInput.value));
  nameInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); nameInput.blur(); }
  });
  const count = document.createElement('span');
  count.className = 'mc-anglecount';
  count.textContent = group.angles.length === 1 ? t('multicam.anglecount.one') : t('multicam.anglecount.many', { n: group.angles.length });
  const del = document.createElement('button');
  del.className = 'mini close mc-del';
  del.textContent = '🗑';
  del.title = t('multicam.delete.title');
  del.setAttribute('aria-label', t('multicam.delete.aria', { name: group.name }));
  del.addEventListener('click', () => deleteMulticamGroup(group));
  head.append(dot, nameInput, count, del);
  card.appendChild(head);

  // ---- angle rows: badge, clip name, offset readout, confidence, remove ----
  const rows = document.createElement('div');
  rows.className = 'mc-angles';
  const results = mcSyncResults.get(group.id) || null;
  group.angles.forEach((a, ai) => {
    const row = document.createElement('div');
    row.className = 'mc-angle-row';
    const badge = document.createElement('span');
    badge.className = 'mc-badge';
    badge.textContent = angleBadgeLabel(ai);
    const name = document.createElement('span');
    name.className = 'mc-clipname';
    name.textContent = mcAngleClipName(a.clipId);
    name.title = t('multicam.clipid.title', { id: a.clipId });
    const off = document.createElement('span');
    const hit = results ? results[a.clipId] : null;
    const offSec = Number(a.offsetSec);
    if (ai === 0 && !hit) {
      off.className = 'mc-offset ref';
      off.textContent = t('multicam.reference');
      off.title = t('multicam.reference.title');
    } else if (hit) {
      off.className = 'mc-offset' + (hit.ok ? '' : ' low');
      off.textContent = hit.offsetSec === null
        ? '—'
        : `${offSec >= 0 ? '+' : ''}${offSec}s`;
      off.title = hit.note || (hit.ok
        ? t('multicam.offset.ok.title')
        : t('multicam.offset.low.title'));
    } else {
      off.className = 'mc-offset none';
      off.textContent = Number.isFinite(offSec) && offSec !== 0
        ? `${offSec >= 0 ? '+' : ''}${offSec}s`
        : t('multicam.notsynced');
      off.title = t('multicam.notsynced.title');
    }
    row.append(badge, name, off);
    if (hit) {
      const conf = document.createElement('span');
      conf.className = 'mc-conf ' + (hit.ok ? 'ok' : 'warn');
      if (hit.offsetSec === null) {
        conf.textContent = t('multicam.syncfailed');
        conf.title = hit.note || t('multicam.syncfailed.title');
      } else {
        const pct = Math.round((Number(hit.confidence) || 0) * 100);
        conf.textContent = hit.ok ? `✓ ${pct}%` : t('multicam.conf.low', { pct });
        conf.title = hit.ok
          ? t('multicam.conf.ok.title')
          : t('multicam.conf.low.title');
      }
      row.appendChild(conf);
    }
    const rm = document.createElement('button');
    rm.className = 'mini mc-rm-angle';
    rm.textContent = '✕';
    rm.title = t('multicam.rmangle.title', { badge: angleBadgeLabel(ai) });
    rm.setAttribute('aria-label', rm.title);
    rm.addEventListener('click', () => {
      if (removeAngleFromGroup(group.id, a.clipId)) {
        clearSwitchPreview(group.id); // angle removal shifts switch indices
        renderMulticamGroups();
        toast(t('multicam.rmangle.toast', { badge: angleBadgeLabel(ai), name: group.name }), 'info', 2200);
      } else {
        toast(t('multicam.rmangle.fail'), 'warn');
      }
    });
    row.appendChild(rm);
    rows.appendChild(row);
  });
  if (!group.angles.length) {
    const hint = document.createElement('div');
    hint.className = 'export-hint';
    hint.textContent = t('multicam.noangles.hint');
    rows.appendChild(hint);
  }
  card.appendChild(rows);

  // ---- drift-correction results panel (Sprint 33B; session-only) ----
  const drift = mcDriftResults.get(group.id);
  if (Array.isArray(drift) && drift.length) {
    card.appendChild(buildMcDriftPanel(group, drift));
  }

  // ---- sync action ----
  const actions = document.createElement('div');
  actions.className = 'mc-card-actions';
  const syncBtn = document.createElement('button');
  syncBtn.className = 'tbtn mc-sync';
  syncBtn.textContent = t('multicam.sync');
  syncBtn.title = t('multicam.sync.title');
  syncBtn.addEventListener('click', () => syncGroupAngles(group));
  // Sprint 33B (task-67): the two podcast auto-switch actions sit next to
  // the sync action - both decode every angle through the SAME getWordAudio
  // PCM path (see autoSwitchPlan / correctGroupDrift).
  const autoBtn = document.createElement('button');
  autoBtn.className = 'tbtn mc-auto';
  autoBtn.textContent = t('multicam.auto');
  autoBtn.title = t('multicam.auto.title');
  autoBtn.addEventListener('click', () => autoSwitchPlan(group));
  const driftBtn = document.createElement('button');
  driftBtn.className = 'tbtn mc-drift';
  driftBtn.textContent = t('multicam.drift');
  driftBtn.title = t('multicam.drift.title');
  driftBtn.addEventListener('click', () => correctGroupDrift(group));
  actions.append(syncBtn, autoBtn, driftBtn);
  card.appendChild(actions);

  // ---- switch plan controls ----
  const pref = mcPlanPrefs.get(group.id) || { intervalSec: 8, snap: false };
  const plan = document.createElement('div');
  plan.className = 'mc-plan';
  const planHead = document.createElement('div');
  planHead.className = 'export-targets-head';
  planHead.textContent = t('multicam.switchplan');
  const intervalRow = document.createElement('div');
  intervalRow.className = 'prop-row';
  const ilabel = document.createElement('label');
  ilabel.textContent = t('multicam.interval');
  const intervalInput = document.createElement('input');
  intervalInput.type = 'number';
  intervalInput.className = 'mc-interval';
  intervalInput.min = '0.5';
  intervalInput.max = '600';
  intervalInput.step = '0.5';
  intervalInput.value = String(pref.intervalSec);
  intervalInput.setAttribute('aria-label', t('multicam.interval.aria'));
  const iunit = document.createElement('span');
  iunit.className = 'unit';
  iunit.textContent = 's';
  intervalRow.append(ilabel, intervalInput, iunit);
  const snapRow = document.createElement('label');
  snapRow.className = 'chk';
  const snapChk = document.createElement('input');
  snapChk.type = 'checkbox';
  snapChk.checked = !!pref.snap;
  snapRow.append(snapChk, document.createTextNode(t('multicam.snap')));
  const boundsHint = document.createElement('div');
  boundsHint.className = 'mc-bounds-hint';
  let nScenes = 0;
  for (const a of group.angles) {
    const c = getClip(a.clipId);
    if (!c) continue;
    const d = getSceneData(c.mediaId);
    if (d) nScenes += d.length;
  }
  boundsHint.textContent = nScenes
    ? (nScenes === 1 ? t('multicam.bounds.one') : t('multicam.bounds.many', { n: nScenes }))
    : t('multicam.bounds.none');
  const savePref = () => {
    mcPlanPrefs.set(group.id, {
      intervalSec: parseFloat(intervalInput.value) || 8,
      snap: snapChk.checked
    });
  };
  intervalInput.addEventListener('input', savePref);
  snapChk.addEventListener('change', savePref);
  const planActions = document.createElement('div');
  planActions.className = 'mc-plan-actions';
  const previewBtn = document.createElement('button');
  previewBtn.className = 'tbtn mc-preview';
  previewBtn.textContent = t('multicam.preview');
  previewBtn.title = t('multicam.preview.title');
  const applyBtn = document.createElement('button');
  applyBtn.className = 'tbtn accent mc-apply';
  applyBtn.textContent = t('multicam.apply');
  applyBtn.title = t('multicam.apply.title');
  planActions.append(previewBtn, applyBtn);
  const planStatus = document.createElement('div');
  planStatus.className = 'export-summary hidden mc-plan-status';
  plan.append(planHead, intervalRow, snapRow, boundsHint, planActions, planStatus);
  card.appendChild(plan);

  const ctl = { interval: intervalInput, snap: snapChk };
  previewBtn.addEventListener('click', () => {
    planStatus.classList.remove('hidden');
    previewSwitchPlan(group, ctl, planStatus);
  });
  applyBtn.addEventListener('click', () => applyMulticamPlan(group, ctl));
  return card;
}

function renameMulticamGroup(group, rawName) {
  const g = findMcGroup(group.id);
  if (!g) { renderMulticamGroups(); return; }
  const name = String(rawName == null ? '' : rawName).trim().slice(0, MULTICAM_NAME_MAX);
  if (!name || name === g.name) { renderMulticamGroups(); return; } // empty keeps the old name
  pushHistory(); // bulk pattern: one undo step (the store has no rename API)
  g.name = name;
  emit('change');
  renderMulticamGroups();
  toast(t('multicam.renamed', { name }), 'good', 2000);
}

function deleteMulticamGroup(group) {
  if (!removeMulticamGroup(group.id)) { toast(t('multicam.delete.fail'), 'warn'); return; }
  clearSwitchPreview(group.id);
  mcSyncResults.delete(group.id);
  mcDriftResults.delete(group.id); // Sprint 33B: the drift panel is session-only
  mcPlanPrefs.delete(group.id);
  renderMulticamGroups();
  renderMcSelection();
  toast(t('multicam.deleted.toast', { name: group.name }), 'info', 2800);
  setStatus(t('multicam.deleted.status'));
}

function createMulticamFromSelection() {
  const picks = mcSelectionClips().filter(p => !p.claimed);
  if (picks.length < 2) {
    toast(t('multicam.create.need'), 'warn', 3600);
    return;
  }
  const g = createMulticamGroup($('mc-name').value, picks.map(p => p.clip.id));
  if (!g) {
    toast(t('multicam.create.fail'), 'warn', 4200);
    return;
  }
  $('mc-name').value = '';
  const status = $('mc-status');
  status.classList.remove('hidden');
  status.textContent = '';
  const bold = document.createElement('b');
  bold.textContent = t('multicam.created', { name: g.name, n: g.angles.length });
  status.append(bold, document.createTextNode(t('multicam.created.next')));
  renderMulticamGroups();
  renderMcSelection();
  toast(t('multicam.created.toast', { name: g.name, n: g.angles.length }), 'good', 3000);
  setStatus(t('multicam.created.status', { name: g.name }));
}

// "Sync angles": decode every angle's media through getWordAudio (the
// wordtiming PCM path - /__media/ fetch -> decodeAudioData -> mono mixdown,
// cached per mediaId) and correlationSync each angle against angle[0].
// Positive offset = that angle's recording was DELAYED vs the reference.
// Confidence is session display only (the group data model persists
// offsetSec, not confidence); low-confidence results are flagged, never
// blocked - the user can still apply the plan manually.
async function syncGroupAngles(group) {
  const runId = ++mcRunId;
  const g = findMcGroup(group.id);
  if (!g) { renderMulticamGroups(); return; }
  if (g.angles.length < 2) { toast(t('multicam.sync.need'), 'warn'); return; }
  setStatus(t('multicam.sync.decoding', { n: g.angles.length }));
  toast(t('multicam.sync.syncing', { n: g.angles.length, name: g.name }), 'info', 2400);
  const results = {};
  const ref = { samples: null, sampleRate: 0 };
  let okCount = 0, lowCount = 0, failCount = 0;
  for (let k = 0; k < g.angles.length; k++) {
    if (runId !== mcRunId) return; // superseded by a newer sync run
    const angle = g.angles[k];
    const clip = getClip(angle.clipId);
    const media = clip ? getMedia(clip.mediaId) : null;
    const hasAudio = !!media && media.kind !== 'image' && media.hasAudio !== false;
    if (!hasAudio) {
      // offsetSec null = "no measurement": the write-back below skips it, so
      // a failed sync never erases a previously synced offset.
      results[angle.clipId] = { offsetSec: null, confidence: 0, ok: false, note: 'no audio stream to sync' };
      failCount++;
      continue;
    }
    let audio;
    try {
      audio = await getWordAudio(media);
    } catch (e) {
      if (runId !== mcRunId) return;
      results[angle.clipId] = { offsetSec: null, confidence: 0, ok: false, note: `decode failed: ${e.message}` };
      failCount++;
      continue;
    }
    if (runId !== mcRunId) return;
    if (k === 0) {
      ref.samples = audio.samples; // angle A is the reference: offset 0 by definition
      ref.sampleRate = audio.sampleRate;
      continue;
    }
    if (!ref.samples) {
      results[angle.clipId] = { offsetSec: null, confidence: 0, ok: false, note: 'angle A could not be decoded' };
      failCount++;
      continue;
    }
    const r = correlationSync({
      samplesA: ref.samples, sampleRateA: ref.sampleRate,
      samplesB: audio.samples, sampleRateB: audio.sampleRate
    });
    results[angle.clipId] = { offsetSec: r.offsetSec, confidence: r.confidence, ok: r.ok };
    if (r.ok) okCount++; else lowCount++;
    if (runId === mcRunId) setStatus(t('multicam.sync.progress', { i: k + 1, total: g.angles.length }));
  }
  if (runId !== mcRunId) return;
  mcSyncResults.set(group.id, results);
  // The run survived awaits: re-find the group (an undo during the run
  // replaced state.project wholesale) before writing anything back.
  const gNow = findMcGroup(group.id);
  if (!gNow) {
    renderMulticamGroups();
    toast(t('multicam.sync.changed'), 'warn', 3800);
    return;
  }
  // Write the offsets in ONE history step (the timeAllCues bulk pattern -
  // see the section header): the store has no per-angle offset setter, and
  // remove+re-add would reorder the rotation and burn two undo steps.
  // Failed angles carry offsetSec null and are skipped (no erasing).
  const changed = gNow.angles.some(a => {
    const hit = results[a.clipId];
    return hit && Number.isFinite(hit.offsetSec) && hit.offsetSec !== Number(a.offsetSec);
  });
  if (changed) {
    pushHistory();
    for (const a of gNow.angles) {
      const hit = results[a.clipId];
      if (hit && Number.isFinite(hit.offsetSec)) a.offsetSec = hit.offsetSec;
    }
    emit('change');
  }
  renderMulticamGroups();
  const parts = [];
  if (okCount) parts.push(t('multicam.sync.confident', { n: okCount }));
  if (lowCount) parts.push(t('multicam.sync.low', { n: lowCount }));
  if (failCount) parts.push(t('multicam.sync.failed', { n: failCount }));
  const kind = failCount && !okCount && !lowCount ? 'bad' : ((lowCount || failCount) ? 'warn' : 'good');
  toast(t('multicam.sync.done', { parts: parts.join(', ') || t('multicam.sync.nothing') }) + (changed ? t('multicam.sync.offsetswritten') : ''), kind, 4600);
  setStatus(t('multicam.sync.status', { name: group.name, parts: parts.join(', ') }));
}

// ---------- Sprint 33B (task-67): podcast multicam auto-switch ----------
// "⚡ Auto-switch plan" + "🎯 Correct drift" - the phase-4 pain #5 answers
// ("cutting a 60-min 2-cam episode angle-by-angle is still grind work").
// Both actions decode every angle's media through getWordAudio - the SAME
// PCM path the sync action uses (/__media/ fetch -> decodeAudioData -> mono
// mixdown, cached per mediaId - see the wordtiming section above) - and feed
// the S33-A engine. The engine's bare-array + attached-`warnings` return
// shape is unwrapped with multicam.js extractWarnings/planStats/driftStats.

// "⚡ Auto-switch plan": run audioEnergyPlan over the group's program span.
// The plan is a PROPOSAL - it lands in the switch-preview session cache (the
// ruler-tick overlay timeline.js paints; 👁 Preview plan writes the same
// cache), so the user can inspect/adjust it and ✂ Apply cut plan is the only
// thing that materialises it. NOTHING is written to the project here.
async function autoSwitchPlan(group) {
  const runId = ++mcRunId;
  const g = findMcGroup(group.id);
  if (!g) { renderMulticamGroups(); return; }
  if (g.angles.length < 2) { toast(t('multicam.auto.need'), 'warn'); return; }
  setStatus(t('multicam.auto.decoding', { n: g.angles.length }));
  toast(t('multicam.auto.start', { n: g.angles.length, name: g.name }), 'info', 2400);
  // Decode every angle (the sync action's loop shape). Angles without audio
  // (or with a failed decode) are simply absent from samplesByMedia - the
  // engine warns per angle ("it can never win a window") and keeps planning.
  const samplesByMedia = {};
  let failed = 0;
  for (let k = 0; k < g.angles.length; k++) {
    if (runId !== mcRunId) return; // superseded by a newer sync/auto/drift run
    const angle = g.angles[k];
    const clip = getClip(angle.clipId);
    const media = clip ? getMedia(clip.mediaId) : null;
    const hasAudio = !!media && media.kind !== 'image' && media.hasAudio !== false;
    if (!hasAudio) { failed++; continue; }
    let audio;
    try {
      audio = await getWordAudio(media);
    } catch (e) {
      if (runId !== mcRunId) return;
      failed++;
      continue;
    }
    if (runId !== mcRunId) return;
    if (audio && clip) {
      samplesByMedia[clip.mediaId] = { samples: audio.samples, sampleRate: audio.sampleRate };
    }
    if (runId === mcRunId) setStatus(t('multicam.auto.progress', { i: k + 1, total: g.angles.length }));
  }
  if (runId !== mcRunId) return;
  // The run survived awaits: re-find the group (an undo during the run
  // replaced state.project wholesale) before writing the proposal.
  const gNow = findMcGroup(group.id);
  if (!gNow) {
    clearSwitchPreview(group.id);
    renderMulticamGroups();
    toast(t('multicam.run.changed'), 'warn', 3800);
    return;
  }
  const plan = audioEnergyPlan({ group: gNow, clips: allClips(), samplesByMedia });
  const warnings = extractWarnings(plan); // bare array + attached .warnings quirk
  const stats = planStats(plan);
  mcLastAutoPlan = { groupId: gNow.id, plan: plan.map(s => ({ start: s.start, end: s.end, angleIndex: s.angleIndex })), warnings, stats };
  if (stats.windows) {
    setSwitchPreview(gNow.id, plan); // the proposal overlay: ruler ticks
  } else {
    clearSwitchPreview(gNow.id); // nothing to propose: drop any stale ticks
  }
  if (stats.windows) {
    const wins = stats.windows === 1 ? t('multicam.windows.one') : t('multicam.windows.many', { n: stats.windows });
    const sw = stats.switches === 1 ? t('multicam.switches.one') : t('multicam.switches.many', { n: stats.switches });
    toast(t('multicam.auto.done', { wins, switches: sw }) + t('multicam.auto.proposal'), 'good', 5600);
    setStatus(t('multicam.auto.done.status', { name: gNow.name, n: stats.windows }));
  } else {
    toast(t('multicam.auto.empty'), 'warn', 4600);
    setStatus(t('multicam.auto.empty.status', { name: gNow.name }));
  }
  if (failed) toast(t('multicam.auto.failed', { n: failed }), 'warn', 4200);
  for (const w of warnings.slice(0, 3)) toast(w, 'warn', 5200);
  if (warnings.length > 3) toast(warnings.length - 3 === 1 ? t('multicam.morewarn.one') : t('multicam.morewarn.many', { n: warnings.length - 3 }), 'warn', 5200);
}

// "🎯 Correct drift": run driftCorrection against angle[0]'s samples (the
// group reference - its offset is 0 by convention and excluded from the
// output). The results are SESSION-ONLY (mcDriftResults): the card renders
// an old -> new + delta + confidence panel; the explicit apply below is the
// only thing that writes them, in ONE history step.
async function correctGroupDrift(group) {
  const runId = ++mcRunId;
  const g = findMcGroup(group.id);
  if (!g) { renderMulticamGroups(); return; }
  if (g.angles.length < 2) { toast(t('multicam.drift.need'), 'warn'); return; }
  setStatus(t('multicam.drift.decoding', { n: g.angles.length }));
  toast(t('multicam.drift.start', { n: g.angles.length, name: g.name }), 'info', 2400);
  // Decode every angle in angle order: decoded[0] is the reference, the rest
  // feed samplesByAngle (the engine's PCM contract shape per media).
  const decoded = [];
  let failed = 0;
  for (let k = 0; k < g.angles.length; k++) {
    if (runId !== mcRunId) return; // superseded by a newer sync/auto/drift run
    const angle = g.angles[k];
    const clip = getClip(angle.clipId);
    const media = clip ? getMedia(clip.mediaId) : null;
    const hasAudio = !!media && media.kind !== 'image' && media.hasAudio !== false;
    if (!hasAudio) { failed++; decoded.push(null); continue; }
    let audio;
    try {
      audio = await getWordAudio(media);
    } catch (e) {
      if (runId !== mcRunId) return;
      failed++;
      decoded.push(null);
      continue;
    }
    if (runId !== mcRunId) return;
    decoded.push(audio ? { samples: audio.samples, sampleRate: audio.sampleRate } : null);
    if (runId === mcRunId) setStatus(t('multicam.drift.progress', { i: k + 1, total: g.angles.length }));
  }
  if (runId !== mcRunId) return;
  // The run survived awaits: re-find the group before writing the panel.
  const gNow = findMcGroup(group.id);
  if (!gNow) {
    mcDriftResults.delete(group.id);
    renderMulticamGroups();
    toast(t('multicam.run.changed'), 'warn', 3800);
    return;
  }
  const ref = decoded[0];
  const samplesByRef = ref || { samples: null, sampleRate: 0 }; // engine warns when invalid
  const samplesByAngle = {};
  for (let k = 1; k < gNow.angles.length; k++) {
    const hit = decoded[k];
    if (hit) samplesByAngle[gNow.angles[k].clipId] = hit;
  }
  const corr = driftCorrection({ group: gNow, samplesByRef, samplesByAngle });
  const warnings = extractWarnings(corr); // bare array + attached .warnings quirk
  mcDriftResults.set(gNow.id, corr.map(e => ({ ...e }))); // fresh copies for the panel
  renderMulticamGroups();
  const stats = driftStats(corr);
  const kind = stats.refined ? ((failed || stats.kept) ? 'warn' : 'good') : ((failed || stats.total) ? 'warn' : 'info');
  toast(t('multicam.drift.done', { refined: stats.refined, kept: stats.kept })
    + (failed ? ' · ' + t('multicam.sync.failed', { n: failed }) : ''), kind, 4600);
  setStatus(t('multicam.drift.done.status', { name: gNow.name, refined: stats.refined, total: stats.total }));
  for (const w of warnings.slice(0, 3)) toast(w, 'warn', 5200);
  if (warnings.length > 3) toast(warnings.length - 3 === 1 ? t('multicam.morewarn.one') : t('multicam.morewarn.many', { n: warnings.length - 3 }), 'warn', 5200);
}

// Write the refined offsets in ONE history step (the S13-B bulk pattern -
// see the section header): the store exposes NO per-angle offset setter, and
// remove+re-add would reorder the rotation and burn extra undo steps. Only
// angles whose refined offset differs are patched; the panel clears after
// the write (its numbers are now the stored ones).
function applyDriftOffsets(group) {
  const g = findMcGroup(group.id);
  const results = mcDriftResults.get(group.id);
  if (!g || !Array.isArray(results) || !results.length) { renderMulticamGroups(); return; }
  // The angles whose refined offset ACTUALLY differs - collected with a loop
  // (not some()/filter() side effects: some() short-circuits and would
  // undercount the toast). Kept entries (deltaSec 0) are no-ops here.
  const pending = [];
  for (const a of g.angles) {
    const hit = results.find(r => r && r.clipId === a.clipId);
    if (hit && Number.isFinite(hit.newOffsetSec) && hit.newOffsetSec !== Number(a.offsetSec)) {
      pending.push({ angle: a, newOffsetSec: hit.newOffsetSec });
    }
  }
  if (!pending.length) {
    toast(t('multicam.drift.nochange'), 'info', 3600);
    return;
  }
  pushHistory();
  for (const p of pending) p.angle.offsetSec = p.newOffsetSec;
  emit('change');
  mcDriftResults.delete(group.id);
  renderMulticamGroups();
  toast(t('multicam.drift.applied', { n: pending.length }), 'good', 4200);
  setStatus(t('multicam.drift.applied.status', { name: g.name, n: pending.length }));
}

// The 🎯 drift results panel: one row per non-reference angle (badge, clip
// name, old -> new offset, delta title, confidence chip - kept entries wear
// the low-conf chip + their per-entry warning line), then the two exits:
// ✔ write the refined offsets (one undo step) or dismiss (clear the panel -
// nothing was written yet).
function buildMcDriftPanel(group, results) {
  const panel = document.createElement('div');
  panel.className = 'mc-drift';
  const head = document.createElement('div');
  head.className = 'export-targets-head';
  head.textContent = t('multicam.drift.panel.head');
  panel.appendChild(head);
  const fmt = (v) => `${Number(v) > 0 ? '+' : ''}${Number(v)}s`;
  for (const entry of results) {
    const row = document.createElement('div');
    row.className = 'mc-drift-row';
    const ai = group.angles.findIndex(a => a && a.clipId === entry.clipId);
    const badge = document.createElement('span');
    badge.className = 'mc-badge';
    badge.textContent = ai >= 0 ? angleBadgeLabel(ai) : '?';
    const name = document.createElement('span');
    name.className = 'mc-clipname';
    name.textContent = mcAngleClipName(entry.clipId);
    const change = document.createElement('span');
    change.className = 'mc-drift-change';
    change.textContent = `${fmt(entry.oldOffsetSec)} → ${fmt(entry.newOffsetSec)}`;
    change.title = t('multicam.drift.change.title', { delta: fmt(entry.deltaSec) });
    const conf = document.createElement('span');
    const moved = Number(entry.deltaSec) !== 0;
    const pct = Math.round((Number(entry.confidence) || 0) * 100);
    conf.className = 'mc-conf ' + (moved ? 'ok' : 'warn');
    conf.textContent = moved ? `✓ ${pct}%` : t('multicam.conf.low', { pct });
    conf.title = moved ? t('multicam.drift.conf.ok.title') : t('multicam.drift.conf.kept.title');
    row.append(badge, name, change, conf);
    panel.appendChild(row);
    const warnList = Array.isArray(entry.warnings) ? entry.warnings : [];
    if (warnList.length) {
      const warn = document.createElement('div');
      warn.className = 'mc-drift-warn';
      warn.textContent = warnList[0];
      warn.title = warnList.join('\n');
      panel.appendChild(warn);
    }
  }
  const foot = document.createElement('div');
  foot.className = 'mc-drift-actions';
  const applyBtn = document.createElement('button');
  applyBtn.className = 'tbtn accent mc-drift-apply';
  applyBtn.textContent = t('multicam.drift.apply');
  applyBtn.title = t('multicam.drift.apply.title');
  applyBtn.addEventListener('click', () => applyDriftOffsets(group));
  const dismissBtn = document.createElement('button');
  dismissBtn.className = 'tbtn mc-drift-dismiss';
  dismissBtn.textContent = t('multicam.drift.dismiss');
  dismissBtn.title = t('multicam.drift.dismiss.title');
  dismissBtn.addEventListener('click', () => {
    mcDriftResults.delete(group.id);
    renderMulticamGroups();
  });
  foot.append(applyBtn, dismissBtn);
  panel.appendChild(foot);
  return panel;
}

// Shared by Preview + Apply: the plan from the card's current controls.
// Duration = the latest angle-clip end (planDurationForGroup); boundaries
// come from the scenes.js session cache when the snap box is checked.
// planAngleSwitches THROWS on invalid geometry - the guards here are what
// keep it safe (an empty angle list is rejected up front).
function multicamPlanForGroup(group, ctl) {
  if (!group.angles.length) {
    toast(t('multicam.plan.noangles'), 'warn');
    return null;
  }
  const clips = allClips();
  const duration = planDurationForGroup(group, clips);
  if (!(duration > 0)) {
    toast(t('multicam.plan.nospan'), 'warn', 3800);
    return null;
  }
  const intervalSec = clamp(parseFloat(ctl.interval.value) || 8, 0.5, 600);
  const boundaries = ctl.snap.checked ? planBoundariesForGroup(group, clips, allSceneData()) : [];
  try {
    const plan = planAngleSwitches({ angles: group.angles.length, duration }, { intervalSec, boundaries });
    return { plan, duration };
  } catch (e) {
    toast(t('multicam.plan.failed', { message: e.message }), 'bad', 4200);
    return null;
  }
}

function previewSwitchPlan(group, ctl, statusEl) {
  const res = multicamPlanForGroup(group, ctl);
  if (!res) return;
  setSwitchPreview(group.id, res.plan);
  const end = res.plan.length ? res.plan[res.plan.length - 1].end : 0;
  statusEl.textContent = '';
  const bold = document.createElement('b');
  bold.textContent = res.plan.length === 1 ? t('multicam.windows.one') : t('multicam.windows.many', { n: res.plan.length });
  statusEl.append(bold, document.createTextNode(
    t('multicam.windows.over', { dur: fmtDur(end) })
  ));
  toast(t('multicam.previewed', { wins: res.plan.length === 1 ? t('multicam.windows.one') : t('multicam.windows.many', { n: res.plan.length }) }), 'good', 2600);
  setStatus(t('multicam.previewed.status', { name: group.name, n: res.plan.length }));
}

// A generated fragment twin of an angle clip (applyAutoCutPlan's fragment
// recipe): static look/feel carries over with detached chroma/color (the
// nested bg/lut objects must not be shared), NO keyframes (clip-relative
// times would need remapping - the same documented compromise as
// applyAutoCutPlan), no transition (the caller assigns it).
function mcFragmentFrom(clip) {
  const chroma = clip.chroma && typeof clip.chroma === 'object'
    ? { ...clip.chroma, bg: { ...(clip.chroma.bg || {}) } } : null;
  const color = clip.color && typeof clip.color === 'object' && !Array.isArray(clip.color)
    ? {
        ...clip.color,
        ...(clip.color.lut && typeof clip.color.lut === 'object' && !Array.isArray(clip.color.lut)
          ? { lut: { ...clip.color.lut } } : {})
      }
    : null;
  return {
    id: uid(), mediaId: clip.mediaId, start: 0, inPoint: 0, duration: 1,
    speed: clip.speed, volume: clip.volume, opacity: clip.opacity, muted: clip.muted,
    fit: clip.fit || 'contain',
    transform: { ...(clip.transform || { x: 0, y: 0, scale: 1, rotation: 0 }) },
    fadeIn: clip.fadeIn || 0, fadeOut: clip.fadeOut || 0,
    title: clip.title ? { ...clip.title } : {
      on: false, text: '', x: 960, y: 540, size: 64, color: '#ffffff',
      animation: 'fade', bg: false, bgColor: '#FF8FC7', bgOpacity: 0.9, uppercase: false, font: 'rounded'
    },
    ...(chroma ? { chroma } : {}),
    ...(color ? { color } : {}),
    transition: null
  };
}

// "Apply cut plan": flatten the current plan and rebuild the group's angle
// clips into the multicam program - windows back-to-back from t=0, each
// angle's tape read from inPoint + offsetSec * speed. ONE history step:
// per track the angle clips are replaced by their fragment runs (first
// fragment reuses the original clip object, so the group's angle refs stay
// valid), then the applied plan is persisted on the group in the same step.
// Angles without windows are left untouched (surfaced as a toast); locked
// tracks veto the whole apply.
function applyMulticamPlan(group, ctl) {
  const g = findMcGroup(group.id);
  if (!g) { renderMulticamGroups(); return; }
  // Sprint 33B: the plan to apply = the cached PROPOSAL when one exists
  // (👁 Preview plan or ⚡ Auto-switch plan wrote it - the ruler ticks the
  // user sees are exactly this), otherwise a fresh plan from the card's
  // controls. The flatten below consumes THE PLAN BEING APPLIED (a group
  // view with switches := plan), not the stored group.switches: the stored
  // list can be empty (never applied yet) or stale, and the applied plan is
  // persisted on the group in this same step - flattening the stored list
  // would desync the rebuilt program from the project record (the S13-B
  // original flattened g.switches; the two only matched after a prior apply).
  const cached = getSwitchPreview(g.id);
  let plan;
  if (cached && cached.length) {
    plan = cached;
  } else {
    const res = multicamPlanForGroup(g, ctl);
    if (!res) return;
    plan = res.plan;
  }
  const { ops, warnings } = flattenMulticamPlan({ group: { ...g, switches: plan }, clips: allClips() });
  if (!ops.length) {
    toast(t('multicam.plan.nofragments', { w: warnings[0] || t('multicam.plan.nothing') }), 'warn', 4600);
    return;
  }
  // ---- pre-flight: per-clip ops, locked tracks, zero-window angles ----
  const opsByClip = new Map();
  for (const op of ops) {
    const list = opsByClip.get(op.clipId);
    if (list) list.push(op); else opsByClip.set(op.clipId, [op]);
  }
  const locked = [];
  const untouched = [];
  for (const a of g.angles) {
    if (!opsByClip.has(a.clipId)) { untouched.push(mcAngleClipName(a.clipId)); continue; }
    const track = findClipTrack(a.clipId);
    if (!track || track.locked) locked.push(mcAngleClipName(a.clipId));
  }
  if (locked.length) {
    toast(locked.length === 1 ? t('multicam.locked.one', { names: locked.join(', ') }) : t('multicam.locked.many', { names: locked.join(', ') }), 'bad', 4600);
    return;
  }
  // ---- ONE history step for the whole rebuild (applyAutoCutPlan precedent) ----
  pushHistory();
  let fragments = 0;
  for (const track of state.project.tracks) {
    if (!track.clips.some(c => opsByClip.has(c.id))) continue;
    const newClips = [];
    for (const clip of track.clips) {
      const clipOps = opsByClip.get(clip.id);
      if (!clipOps) { newClips.push(clip); continue; }
      const frags = multicamFragmentLayout(clipOps);
      if (!frags.length) { newClips.push(clip); continue; } // defensive
      const origTransition = clip.transition || null;
      for (let i = 0; i < frags.length; i++) {
        const f = frags[i];
        const c = i > 0 ? mcFragmentFrom(clip) : clip; // first keeps the original object + id
        c.start = f.start;
        c.inPoint = f.inPoint;
        c.duration = f.duration;
        // the outgoing transition survives on the LAST fragment only; inner
        // window boundaries are hard cuts (applyAutoCutPlan convention).
        c.transition = f.last ? origTransition : null;
        newClips.push(c);
        fragments++;
      }
    }
    track.clips = newClips;
    reconcileTrack(track);
  }
  // Persist the applied plan on the group IN THE SAME history step: the
  // project then records what the program is (setGroupSwitches would burn a
  // second undo step; the plan is valid by construction - planAngleSwitches
  // or the cached ⚡/👁 proposal, angleIndex within range: angle removal
  // clears the preview cache, and the engine indexes the same angle list).
  g.switches = plan.map(s => ({ start: s.start, end: s.end, angleIndex: s.angleIndex }));
  clearSwitchPreview(g.id); // plan materialised - the preview ticks go away
  state.selection.clear();
  emit('change');
  renderMulticamGroups();
  zoomFit();
  refreshPreviewEmpty();
  toast(t('multicam.applied', { frags: fragments === 1 ? t('multicam.fragments.one') : t('multicam.fragments.many', { n: fragments }) }), 'good', 4200);
  for (const w of warnings.slice(0, 3)) toast(w, 'warn', 5200);
  if (warnings.length > 3) toast(warnings.length - 3 === 1 ? t('multicam.morewarnings.one') : t('multicam.morewarnings.many', { n: warnings.length - 3 }), 'warn', 5200);
  if (untouched.length) {
    toast(t('multicam.untouched', { names: untouched.join(', ') }), 'warn', 5200);
  }
  setStatus(t('multicam.applied.status', { name: g.name, n: fragments }));
}

function openMulticam() {
  if (!state.project) return;
  $('mc-status').classList.add('hidden');
  $('multicam-modal').classList.remove('hidden');
  renderMulticam();
}

function wireMulticam() {
  $('btn-multicam').addEventListener('click', openMulticam);
  $('mc-close').addEventListener('click', () => $('multicam-modal').classList.add('hidden'));
  $('mc-done').addEventListener('click', () => $('multicam-modal').classList.add('hidden'));
  $('mc-create').addEventListener('click', createMulticamFromSelection);
  // keep the candidate list fresh while the dialog is open (selection only -
  // the group cards never depend on it)
  on('selection', () => {
    if (!$('multicam-modal').classList.contains('hidden')) renderMcSelection();
  });
}

// ---------- 🖼 Covers (Sprint 14B: Thumbnail & Cover Studio, GUI half) ----------
// The GUI half of the shipped covers.js engine: the modal drives
// buildCoverPlan with live form state, paints every plan with a small
// painter-order canvas renderer (text/rect/circle/arrow + the 'image' blocks
// coverWithFrame may insert), and batch-exports the deterministic A/B set.
//
// FRAME-GRAB DECISION — option (a): the engine is vector-first and DOM-free,
// so "Use current frame" captures the preview canvas via preview.frameDataUrl
// (safe-zone guides hidden for the grab, exactly like saveFrame) and passes
// the dataURL to the appended pure helper coverWithFrame, which returns a new
// plan with ONE minimal 'image' block: face-circle / arrow-callout templates
// fill their face circle with it (circular clip + cover-crop), every other
// template swaps the palette backdrop for the full-frame image. The engine
// stays pure geometry; all drawing lives here in app.js.
//
// EXPORT PATH: window.api.saveCard(dataUrl, name) - the established
// canvas→PNG→file path the title-card and templates flows already use (main
// process writes userData/cards/<name>-<timestamp>.png, no dialog). "Export
// all" loops it once per variant; coverVariantFileName keeps the three names
// distinct. Files land in the cards folder rather than the media bin because
// covers are deliverables, not timeline clips.

let cvTemplateId = 'bold-banner';
let cvSizeId = 'youtube';
let cvPaletteId = BRAND_PALETTES[0].id;
let cvSafeZone = false;
let cvFrameData = null;          // captured preview frame (dataURL) or null
let cvVariants = [];             // buildVariantSet(3, ...) output
const cvFrameImages = new Map(); // dataURL -> Image (loaded lazily, cached)
let cvPreviewTimer = null;

function cvOpts() {
  // every field is sent; the engine ignores what the template does not read
  // and repairs junk (caps, defaults, warnings) - see covers.js
  return {
    template: cvTemplateId,
    size: cvSizeId,
    headline: $('cv-headline').value,
    subtext: $('cv-subtext').value,
    number: $('cv-number').value,
    before: $('cv-before').value,
    after: $('cv-after').value,
    caption: $('cv-caption').value,
    palette: cvPaletteId
  };
}

function cvCurrentPlan() {
  return buildCoverPlan(cvOpts());
}

// The plan actually painted/exported: the raw engine plan, plus the captured
// frame layer when one was grabbed (coverWithFrame is pure + total).
function cvPaintedPlan(plan) {
  return cvFrameData ? coverWithFrame(plan, cvFrameData) : plan;
}

function cvFrameImage(src) {
  let img = cvFrameImages.get(src);
  if (!img) {
    img = new Image();
    img.onload = () => {
      // repaint every visible canvas as soon as the frame decodes
      if (!$('covers-modal').classList.contains('hidden')) scheduleCvPreview();
    };
    img.src = src;
    cvFrameImages.set(src, img);
  }
  return img;
}

function cvImageReady(img) {
  if (img.complete && img.naturalWidth > 0) return Promise.resolve(true);
  return new Promise(res => {
    img.addEventListener('load', () => res(true), { once: true });
    img.addEventListener('error', () => res(false), { once: true });
  });
}

// ---------- canvas painter (painter order per the covers.js block contract) ----------
function cvPaintArrow(ctx, b) {
  const horizontal = b.rotate === 0 || b.rotate === 180;
  const len = horizontal ? b.w : b.h;      // in-frame length along the tip axis
  const thick = horizontal ? b.h : b.w;    // bbox width across the tip axis
  const headLen = Math.max(4, Math.min(len * 0.5, thick * 1.5));
  const shaftT = Math.max(2, thick * 0.42);
  ctx.save();
  ctx.translate(b.x, b.y);
  ctx.rotate((b.rotate || 0) * Math.PI / 180); // 0=right, 90=down, 180=left, 270=up
  ctx.fillStyle = b.color;
  ctx.fillRect(-len / 2, -shaftT / 2, len - headLen, shaftT); // shaft
  ctx.beginPath();                                        // head
  ctx.moveTo(len / 2, 0);
  ctx.lineTo(len / 2 - headLen, -thick / 2);
  ctx.lineTo(len / 2 - headLen, thick / 2);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function cvPaintImage(ctx, b) {
  const img = cvFrameImage(b.src);
  if (!img.complete || !img.naturalWidth) { scheduleCvPreview(); return; } // redraw once decoded
  const dw = b.w, dh = b.h;
  const crop = coverImageCrop(img.naturalWidth, img.naturalHeight, dw, dh);
  if (!(crop.sw > 0 && crop.sh > 0)) return;
  ctx.save();
  if (b.clip === 'circle') {
    ctx.beginPath();
    ctx.arc(b.x, b.y, Math.min(dw, dh) / 2, 0, Math.PI * 2);
    ctx.clip();
  }
  ctx.drawImage(img, crop.sx, crop.sy, crop.sw, crop.sh, b.x - dw / 2, b.y - dh / 2, dw, dh);
  ctx.restore();
}

function cvPaintText(ctx, b) {
  const display = b.role === 'headline' || b.role === 'label';
  ctx.font = display
    ? `700 ${b.fontSize}px Fredoka, Nunito, 'Segoe UI', sans-serif`
    : `600 ${b.fontSize}px Nunito, 'Segoe UI', sans-serif`;
  ctx.fillStyle = b.color;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(b.text, b.x, b.y);
}

/**
 * Paint a cover plan into a canvas of cw x ch: letterbox-fit via
 * coverPreviewFit, blocks in painter order, optional dashed safe-zone guide
 * from plan.zone. Total: junk plans/dims paint nothing instead of throwing.
 */
function paintCoverPlan(ctx, plan, cw, ch, showZone) {
  ctx.clearRect(0, 0, cw, ch);
  if (!plan || !Array.isArray(plan.blocks) || !plan.size) return;
  const fit = coverPreviewFit(plan.size.width, plan.size.height, cw, ch);
  if (!(fit.scale > 0)) return;
  ctx.save();
  ctx.translate(fit.dx, fit.dy);
  ctx.scale(fit.scale, fit.scale);
  for (const b of plan.blocks) {
    if (!b || typeof b !== 'object') continue;
    if (b.kind === 'rect') {
      ctx.fillStyle = b.color;
      ctx.fillRect(b.x - b.w / 2, b.y - b.h / 2, b.w, b.h);
    } else if (b.kind === 'circle') {
      ctx.fillStyle = b.color;
      ctx.beginPath();
      ctx.arc(b.x, b.y, Math.max(0.5, Math.min(b.w, b.h) / 2), 0, Math.PI * 2);
      ctx.fill();
    } else if (b.kind === 'arrow') {
      cvPaintArrow(ctx, b);
    } else if (b.kind === 'image') {
      cvPaintImage(ctx, b);
    } else if (b.kind === 'text' && b.text) {
      cvPaintText(ctx, b);
    }
  }
  if (showZone && plan.zone && plan.zone.w > 0 && plan.zone.h > 0) {
    ctx.strokeStyle = 'rgba(255, 92, 147, .95)';
    ctx.lineWidth = 2 / fit.scale; // ~2px on screen whatever the fit scale
    ctx.setLineDash([8 / fit.scale, 6 / fit.scale]);
    ctx.strokeRect(plan.zone.x, plan.zone.y, plan.zone.w, plan.zone.h);
    ctx.setLineDash([]);
  }
  ctx.restore();
}

// Render a plan at its FULL platform size (export path): offscreen canvas,
// no guides. Shared by the full-size exports and the Sprint 23B context-pack
// sampler (which crops the rendered canvas by coverThumbRect's source rect).
function cvRenderPlanCanvas(plan) {
  const w = plan && plan.size ? plan.size.width : 0;
  const h = plan && plan.size ? plan.size.height : 0;
  if (!(w > 0 && h > 0)) return null;
  const cv = document.createElement('canvas');
  cv.width = w;
  cv.height = h;
  paintCoverPlan(cv.getContext('2d'), plan, w, h, false);
  return cv;
}

// S41 (task-80 item 2): the S35 JPEG budget walk, producing real files.
// (The S35-era cvRenderFullSize PNG helper is gone: both covers-modal export
// paths ride the walk below; the S23B context-pack sampler renders through
// cvRenderPlanCanvas directly and stays PNG by design.)
// The canvas encodes at the ladder's current rung (coverExportSpec's
// qualityLadder), coverDataUrlBytes measures the base64 payload against the
// platform target, and nextCoverExportQuality decides the step: fits -> ship
// this rung; otherwise walk to the rung it names; ladder bottom without
// fitting -> exhausted (ship the smallest render + the caller warns). Returns
// { dataUrl, fits, quality } or null when the canvas refused to render/encode
// (a render failure, distinct from a budget failure). Pure of DOM state
// beyond the offscreen canvas; deterministic per plan + cvSizeId.
function cvRenderJpegUnderBudget(plan) {
  const cv = cvRenderPlanCanvas(plan);
  if (!cv) return null;
  const { spec } = coverExportSpec(cvSizeId);
  let dataUrl = null;
  let idx = 0;
  let step = null;
  for (;;) {
    try {
      dataUrl = cv.toDataURL('image/jpeg', spec.qualityLadder[idx]);
    } catch (e) {
      return null;
    }
    step = nextCoverExportQuality(coverDataUrlBytes(dataUrl), cvSizeId, idx);
    if (step.fits || step.exhausted) break;
    idx = step.index; // the helper's next rung down
  }
  return { dataUrl, fits: step.fits, quality: spec.qualityLadder[idx] };
}

// ---------- modal rendering ----------
function applyCvFieldVisibility() {
  const f = coverFieldsForTemplate(cvTemplateId);
  $('cv-headline-row').classList.toggle('hidden', !f.headline);
  $('cv-subtext-row').classList.toggle('hidden', !f.subtext);
  $('cv-number-row').classList.toggle('hidden', !f.number);
  $('cv-beforeafter-row').classList.toggle('hidden', !f.beforeAfter);
  $('cv-caption-row').classList.toggle('hidden', !f.caption);
}

function renderCvTemplates() {
  const host = $('cv-templates');
  if (!host) return;
  host.textContent = '';
  for (const t of COVER_TEMPLATES) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'cv-tpl' + (cvTemplateId === t.id ? ' active' : '');
    card.title = dataLabel('cvtpl', t.id, 'description', t.description);
    const cv = document.createElement('canvas');
    cv.width = 128;
    cv.height = 80;
    cv.className = 'cv-tpl-canvas';
    cv.setAttribute('aria-hidden', 'true');
    const label = document.createElement('span');
    label.className = 'cv-tpl-name';
    label.textContent = dataLabel('cvtpl', t.id, 'name', t.name);
    card.append(cv, label);
    card.addEventListener('click', () => {
      if (cvTemplateId === t.id) return;
      cvTemplateId = t.id;
      applyCvFieldVisibility();
      updateCvFrameUi();
      renderCvTemplates();
      drawCvPreview();
      drawCvContextMockup(); // S23B: the context mockup shows the live plan
    });
    host.appendChild(card);
    // mini preview: this template under the LIVE form state + palette + size
    const mini = cvPaintedPlan(buildCoverPlan({ ...cvOpts(), template: t.id }));
    paintCoverPlan(cv.getContext('2d'), mini, cv.width, cv.height, false);
  }
}

function renderCvSizes() {
  const host = $('cv-sizes');
  if (!host) return;
  host.textContent = '';
  for (const s of Object.values(COVER_SIZES)) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'cv-size' + (cvSizeId === s.id ? ' active' : '');
    const nm = document.createElement('span');
    nm.textContent = s.name;
    const dm = document.createElement('small');
    dm.textContent = `${s.width} × ${s.height}`;
    b.append(nm, dm);
    b.addEventListener('click', () => {
      if (cvSizeId === s.id) return;
      cvSizeId = s.id;
      renderCvSizes();
      renderCvTemplates();
      drawCvPreview();
      drawCvContextMockup(); // S23B: the crop rule samples the new size
    });
    host.appendChild(b);
  }
}

function renderCvPalettes() {
  const host = $('cv-palettes');
  if (!host) return;
  host.textContent = '';
  for (const p of BRAND_PALETTES) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'style-chip' + (cvPaletteId === p.id ? ' active' : '');
    const sw = document.createElement('span');
    sw.className = 'style-swatch';
    for (const c of [p.from, p.to, p.accent]) {
      const i = document.createElement('i');
      i.style.background = c;
      sw.appendChild(i);
    }
    const label = document.createElement('span');
    label.textContent = dataLabel('palette', p.id, null, p.name);
    b.append(sw, label);
    b.addEventListener('click', () => {
      cvPaletteId = p.id;
      renderCvPalettes();
      renderCvTemplates();
      drawCvPreview();
      drawCvContextMockup(); // S23B: the context mockup shows the live plan
    });
    host.appendChild(b);
  }
}

function drawCvPreview() {
  const cv = $('cv-preview');
  if (!cv) return;
  const plan = cvPaintedPlan(cvCurrentPlan());
  // canvas sized to the cover aspect (letterboxing is the fit helper's job,
  // but matching the aspect keeps the modal preview crisp at any size)
  const ratio = plan.size.width / plan.size.height;
  const box = 380;
  const w = ratio >= 1 ? box : Math.round(box * ratio);
  const h = ratio >= 1 ? Math.round(box / ratio) : box;
  cv.width = w;
  cv.height = h;
  paintCoverPlan(cv.getContext('2d'), plan, w, h, cvSafeZone);
  drawCvPhonePreview(); // S35 (task-71 item 8): keep the phone-scale preview in sync
  updateCvPackSpec();   // S35: the export-pack spec line tracks size + headline
}

// ---------- S35 (task-71 item 8): phone-scale preview + export pack spec ----------
// The covers modal shows the live plan at ~320 px wide (a phone feed thumbnail
// scale) with a legibility verdict from covers.phonePreviewMetrics, and a spec
// line stating the exact export target (1280x720 <2 MB for YouTube, per-channel
// filename conventions).
// S41 (task-80 item 2): the budget walk (nextCoverExportQuality +
// coverDataUrlBytes + the spec qualityLadder) now PRODUCES the file - the
// saveCard IPC took a format hint (main.js/preload.js) and the covers modal
// save/export paths render JPEGs through cvRenderJpegUnderBudget below. The
// over-budget warning survives, now meaning "even the smallest ladder rung
// passed the target" (ladder exhausted), not "PNG cannot guarantee it".
let cvPhone = false;

function drawCvPhonePreview() {
  const cv = $('cv-phone-canvas');
  const verdict = $('cv-phone-verdict');
  if (!cv) return;
  if (!cvPhone) {
    cv.classList.add('hidden');
    if (verdict) verdict.classList.add('hidden');
    return;
  }
  const plan = cvPaintedPlan(cvCurrentPlan());
  const metrics = phonePreviewMetrics(plan, PHONE_PREVIEW_WIDTH);
  cv.width = metrics.width;
  cv.height = metrics.height;
  cv.classList.remove('hidden');
  paintCoverPlan(cv.getContext('2d'), plan, metrics.width, metrics.height, false);
  if (verdict) {
    verdict.classList.remove('hidden');
    verdict.classList.toggle('cv-phone-bad', metrics.legible === false);
    verdict.classList.toggle('cv-phone-ok', metrics.legible === true);
    if (metrics.legible === null) verdict.textContent = t('covers.phone.noheadline');
    else if (metrics.legible) verdict.textContent = t('covers.phone.legible', { px: metrics.minHeadlinePx, w: metrics.width });
    else verdict.textContent = t('covers.phone.small', { px: metrics.minHeadlinePx, w: metrics.width });
  }
}

function updateCvPackSpec() {
  const el = $('cv-pack-spec');
  if (!el) return;
  const { spec } = coverExportSpec(cvSizeId);
  let names;
  try {
    names = cvVariants.length
      ? buildCoverExportPack(cvVariants.map(v => ({ label: v.name })), cvSizeId).map(e => e.fileName)
      : [coverPackFileName(cvCurrentPlan().headline || 'cover', cvSizeId, '')];
  } catch (e) { names = []; }
  const shown = names.slice(0, 3).join(', ') + (names.length > 3 ? ' …' : '');
  el.textContent = t('covers.pack.spec', {
    w: spec.width, h: spec.height, kb: Math.round(spec.targetBytes / 1024), names: shown
  });
}

function scheduleCvPreview() {
  if (cvPreviewTimer) clearTimeout(cvPreviewTimer);
  cvPreviewTimer = setTimeout(() => {
    renderCvTemplates();
    drawCvPreview();
    drawCvContextMockup(); // S23B: keep the context mockup in sync
  }, 120);
}

function renderCvVariants() {
  const host = $('cv-variants');
  const hint = $('cv-variants-hint');
  const exportBtn = $('cv-export-all');
  if (!host) return;
  host.textContent = '';
  if (!cvVariants.length) {
    if (hint) hint.classList.remove('hidden');
    exportBtn.disabled = true;
    return;
  }
  if (hint) hint.classList.add('hidden');
  exportBtn.disabled = false;
  for (const v of cvVariants) {
    const card = document.createElement('div');
    card.className = 'cv-variant';
    const cv = document.createElement('canvas');
    cv.width = 112;
    cv.height = 70;
    cv.setAttribute('aria-hidden', 'true');
    const name = document.createElement('span');
    name.className = 'cv-variant-name';
    name.textContent = v.name;
    card.append(cv, name);
    host.appendChild(card);
    paintCoverPlan(cv.getContext('2d'), cvPaintedPlan(v.plan), cv.width, cv.height, false);
  }
}

function updateCvFrameUi() {
  const btn = $('cv-frame');
  const note = $('cv-frame-note');
  if (!btn || !note) return;
  if (cvFrameData) {
    btn.textContent = t('covers.frame.remove');
    const hasFace = cvCurrentPlan().blocks.some(b => b && b.role === 'face');
    note.textContent = hasFace
      ? t('covers.frame.note.face')
      : t('covers.frame.note.noface');
    note.classList.remove('hidden');
  } else {
    btn.textContent = t('covers.useframe');
    note.classList.add('hidden');
  }
}

// ---------- actions ----------
function useCurrentFrame() {
  if (cvFrameData) {
    cvFrameData = null;
    updateCvFrameUi();
    scheduleCvPreview();
    toast(t('covers.frame.removed'), 'info', 1800);
    return;
  }
  if (timelineDuration() <= 0) {
    toast(t('covers.frame.notimeline'), 'warn');
    return;
  }
  // frameDataUrl renders the live canvas synchronously at the playhead; hide
  // the safe-zone guides for the grab so they never bake in (saveFrame pattern)
  const prevSafe = state.safeZones;
  let data = null;
  try {
    state.safeZones = false;
    data = preview.frameDataUrl('image/png');
  } finally {
    state.safeZones = prevSafe;
  }
  if (!data) { toast(t('toast.framerenderfail'), 'bad'); return; }
  cvFrameData = data;
  cvFrameImage(data); // warm the decode cache so the next repaint has it ready
  updateCvFrameUi();
  scheduleCvPreview();
  toast(t('covers.frame.captured'), 'good');
  setStatus(t('covers.frame.captured.status'));
}

function generateCvVariants() {
  cvVariants = buildVariantSet(3, cvOpts());
  renderCvVariants();
  updateCvPackSpec(); // S35 (task-71 item 8): the spec line lists the variant filenames
  toast(t('covers.abset.generated'), 'info', 3800);
  setStatus(t('covers.abset.generated.status'));
}

async function exportAllCovers() {
  if (!cvVariants.length) { toast(t('covers.abset.need'), 'warn'); return; }
  const btn = $('cv-export-all');
  btn.disabled = true;
  let saved = 0;
  let overBudget = 0; // S41 (task-80 item 2): ladder-EXHAUSTED renders - even
  // the smallest quality rung passed the platform target (S35 shipped PNGs
  // and counted plain over-budget renders here; the walk now fixes that).
  try {
    if (cvFrameData) await cvImageReady(cvFrameImage(cvFrameData));
    for (const v of cvVariants) {
      try {
        // S41: the budget walk produces the file - JPEG at the first ladder
        // rung that fits (or the smallest rung when the ladder exhausts).
        const render = cvRenderJpegUnderBudget(cvPaintedPlan(v.plan));
        if (!render || !render.dataUrl) continue;
        if (!render.fits) overBudget++;
        const p = await window.api.saveCard(render.dataUrl, coverVariantFileName(v, cvSizeId), 'jpeg');
        if (p) saved++;
      } catch (e) { /* one bad variant never sinks the batch */ }
    }
    if (saved) {
      toast(saved === 1 ? t('covers.saved.one') : t('covers.saved.many', { n: saved }), 'good', 4600);
      setStatus(saved === 1 ? t('covers.exported.jpeg.one') : t('covers.exported.jpeg.many', { n: saved }));
    } else {
      toast(t('covers.saved.none'), 'warn');
    }
    if (overBudget) {
      toast(t('covers.overbudget', { kb: Math.round(COVER_EXPORT_TARGET_BYTES / 1024), n: overBudget }), 'warn', 7000);
    }
  } finally {
    btn.disabled = false;
  }
}

async function saveCurrentCover() {
  const plan = cvPaintedPlan(cvCurrentPlan());
  if (cvFrameData) await cvImageReady(cvFrameImage(cvFrameData));
  // S41 (task-80 item 2): the JPEG budget walk produces the file (the S35
  // ladder rendered + measured + walked; see cvRenderJpegUnderBudget). A
  // render failure still reports; the over-budget warning now fires only when
  // the ladder EXHAUSTED (smallest rung still over the platform target).
  const render = cvRenderJpegUnderBudget(plan);
  if (!render || !render.dataUrl) { toast(t('covers.renderfail'), 'bad'); return; }
  if (!render.fits) {
    toast(t('covers.overbudget', { kb: Math.round(COVER_EXPORT_TARGET_BYTES / 1024), n: 1 }), 'warn', 7000);
  }
  try {
    const p = await window.api.saveCard(render.dataUrl, coverFileName(plan, cvSizeId), 'jpeg');
    if (p) {
      toast(t('covers.saved.toast'), 'good', 4200);
      setStatus(t('covers.exported'));
    }
  } catch (e) {
    toast(t('covers.savefail', { message: e.message }), 'bad', 5000);
  }
}

// ---------- Sprint 41 (task-80 item 3): Cover Studio plan registry UI ----------
// Runtime-built DOM (index.html is out of the S41 write scope - the S33-B
// drift-panel precedent): a "Cover plans" section under the palette row of
// the modal's left column.
//   SAVE   = the current cvOpts() field snapshot into project.coverPlans
//            under the typed name (store.saveCoverPlan; covers.js
//            normalizeCoverPlanRecord canonicalizes the record - the session
//            frame layer never rides project JSON).
//   LOAD   = the record rides back into the modal fields (registry ids are
//            re-checked against the registries here so the field visibility +
//            chip rendering stay sane), then the preview repaints.
//   REMOVE = store.removeCoverPlan.
// The Shorts dialog resolves the SAME registry at export time (coverSource
// 'plan' - see generateShortCoverData), which is where the S32-B fallback
// warning goes away for known plans.
let cvPlanSection = null;    // { root, input, list, saveBtn, capHint } once built
let cvPlanNameDraft = '';    // keeps the typed name across re-renders (locale switch)

function renderCvPlanSection() {
  const host = document.querySelector('.cv-left');
  if (!host) return;
  if (cvPlanSection && cvPlanSection.root) cvPlanSection.root.remove();
  const root = document.createElement('div');
  root.className = 'cv-plan-section';
  const head = document.createElement('div');
  head.className = 'export-targets-head';
  head.textContent = t('covers.plan.head');
  // Sprint 48 (task-86 item 1): the cap is no longer silent - a live count
  // chip under the heading shows registry usage against COVER_PLAN_LIMIT.
  const ids = listCoverPlanIds();
  const count = document.createElement('div');
  count.className = 'cv-plan-count';
  count.textContent = t('covers.plan.count', { n: ids.length, max: COVER_PLAN_LIMIT });
  const label = document.createElement('label');
  label.className = 'fld wide';
  const span = document.createElement('span');
  span.textContent = t('covers.plan.name');
  const input = document.createElement('input');
  input.type = 'text';
  input.maxLength = COVER_PLAN_NAME_MAX;
  input.placeholder = t('covers.plan.name.ph');
  input.setAttribute('aria-label', t('covers.plan.name'));
  input.value = cvPlanNameDraft;
  input.addEventListener('input', () => { cvPlanNameDraft = input.value; updateCvPlanSaveState(); });
  label.append(span, input);
  const actions = document.createElement('div');
  actions.className = 'cv-frame-actions';
  const saveBtn = document.createElement('button');
  saveBtn.type = 'button';
  saveBtn.className = 'tbtn mini accent';
  saveBtn.textContent = t('covers.plan.save');
  saveBtn.addEventListener('click', saveCvPlanFromUi);
  actions.appendChild(saveBtn);
  // Sprint 48 (task-86 item 1): the cap explanation - visible exactly when a
  // NEW name cannot be added (the registry is full). Typing an EXISTING name
  // hides it again: that save overwrites, and the cap never blocks a replace.
  const capHint = document.createElement('div');
  capHint.className = 'export-hint cv-plan-cap';
  capHint.setAttribute('role', 'status');
  capHint.textContent = t('covers.plan.cap.hint', { max: COVER_PLAN_LIMIT });
  const list = document.createElement('div');
  list.className = 'cv-variants'; // the A/B-set row layout doubles as the plan chip row
  if (!ids.length) {
    const empty = document.createElement('div');
    empty.className = 'export-hint';
    empty.textContent = t('covers.plan.none');
    list.appendChild(empty);
  }
  for (const id of ids) {
    const item = document.createElement('span');
    item.style.display = 'inline-flex';
    item.style.alignItems = 'center';
    item.style.gap = '4px';
    item.style.margin = '2px 8px 2px 0';
    const loadBtn = document.createElement('button');
    loadBtn.type = 'button';
    loadBtn.className = 'style-chip';
    loadBtn.textContent = id;
    loadBtn.setAttribute('aria-label', t('covers.plan.load.aria', { name: id }));
    loadBtn.addEventListener('click', () => loadCvPlanFromRegistry(id));
    const rmBtn = document.createElement('button');
    rmBtn.type = 'button';
    rmBtn.className = 'mini'; // NOT .mini.close - that class is absolutely positioned for modal headers
    rmBtn.textContent = '✕';
    rmBtn.setAttribute('aria-label', t('covers.plan.remove.aria', { name: id }));
    rmBtn.addEventListener('click', () => removeCvPlanFromRegistry(id));
    item.append(loadBtn, rmBtn);
    list.appendChild(item);
  }
  root.append(head, count, label, actions, capHint, list);
  host.appendChild(root);
  cvPlanSection = { root, input, list, saveBtn, capHint };
  updateCvPlanSaveState(); // mirror the verdict into the button + hint (S48)
}

// Sprint 48 (task-86 item 1): mirror coverPlanSaveVerdict into the save
// button + the cap hint. Runs on every input event and after every re-render
// (save/remove/locale switch), so the disabled state + the explanation track
// the typed name live.
function updateCvPlanSaveState() {
  if (!cvPlanSection) return;
  const verdict = coverPlanSaveVerdict(cvPlanSection.input.value, listCoverPlanIds());
  cvPlanSection.saveBtn.disabled = verdict === 'cap';
  cvPlanSection.capHint.classList.toggle('hidden', verdict !== 'cap');
}

function saveCvPlanFromUi() {
  const input = cvPlanSection ? cvPlanSection.input : null;
  const raw = input ? String(input.value) : '';
  const name = normalizeCoverPlanId(raw);
  if (!name) { toast(t('covers.plan.noname'), 'warn'); return; }
  // Sprint 48 (task-86 item 1): the cap re-check rides BEFORE the write -
  // the button is disabled at cap, but the verdict also guards the non-button
  // routes. An EXISTING name overwrites (verdict 'overwrite') even at cap.
  if (coverPlanSaveVerdict(name, listCoverPlanIds()) === 'cap') {
    toast(t('covers.plan.cap.toast'), 'warn', 5200);
    return;
  }
  // false = identical re-write (the store no-op policy): the plan is in the
  // registry in this exact form already - from the user's view it saved.
  saveCoverPlan(name, cvOpts());
  cvPlanNameDraft = '';
  renderCvPlanSection();
  toast(t('covers.plan.saved', { name }), 'good', 4200);
  setStatus(t('covers.plan.saved.status', { name }));
}

function loadCvPlanFromRegistry(id) {
  const record = getCoverPlan(id);
  if (!record) {
    toast(t('covers.plan.loadfail', { name: id }), 'warn', 4200);
    renderCvPlanSection(); // a vanished entry (hand-edited project) drops off the list
    return;
  }
  // Registry ids re-checked against the registries so the modal's field
  // visibility + chip rendering stay sane ('' = "not given": keep the
  // current modal selection; buildCoverPlan would default them anyway).
  if (COVER_TEMPLATES.some(tp => tp.id === record.template)) cvTemplateId = record.template;
  if (Object.prototype.hasOwnProperty.call(COVER_SIZES, record.size)) cvSizeId = record.size;
  if (BRAND_PALETTES.some(p => p.id === record.palette)) cvPaletteId = record.palette;
  $('cv-headline').value = record.headline;
  $('cv-subtext').value = record.subtext;
  $('cv-number').value = record.number;
  $('cv-before').value = record.before;
  $('cv-after').value = record.after;
  $('cv-caption').value = record.caption;
  applyCvFieldVisibility();
  renderCvTemplates();
  renderCvSizes();
  renderCvPalettes();
  scheduleCvPreview();
  updateCvPackSpec(); // the spec line tracks cvSizeId
  toast(t('covers.plan.loaded', { name: id }), 'good', 4200);
  setStatus(t('covers.plan.loaded.status', { name: id }));
}

function removeCvPlanFromRegistry(id) {
  if (!removeCoverPlan(id)) return;
  renderCvPlanSection();
  toast(t('covers.plan.removed', { name: id }), 'info', 3600);
}

function openCovers() {
  if (!state.project) return;
  $('covers-modal').classList.remove('hidden');
  applyCvFieldVisibility();
  renderCvTemplates();
  renderCvSizes();
  renderCvPalettes();
  renderCvVariants();
  renderCvPlanSection();     // Sprint 41 (task-80 item 3): the plan registry section
  updateCvFrameUi();
  drawCvPreview();
  renderCvContextChips();    // S23B
  drawCvContextMockup();     // S23B
}

function wireCovers() {
  $('btn-covers').addEventListener('click', openCovers);
  $('cv-close').addEventListener('click', () => $('covers-modal').classList.add('hidden'));
  $('cv-done').addEventListener('click', () => $('covers-modal').classList.add('hidden'));
  $('cv-save').addEventListener('click', saveCurrentCover);
  $('cv-generate').addEventListener('click', generateCvVariants);
  $('cv-export-all').addEventListener('click', exportAllCovers);
  $('cv-frame').addEventListener('click', useCurrentFrame);
  $('cv-safezone').addEventListener('change', () => {
    cvSafeZone = $('cv-safezone').checked;
    drawCvPreview();
  });
  // S35 (task-71 item 8): phone-scale legibility preview toggle
  const cvPhoneBox = $('cv-phone');
  if (cvPhoneBox) cvPhoneBox.addEventListener('change', () => {
    cvPhone = cvPhoneBox.checked;
    drawCvPhonePreview();
  });
  for (const id of ['cv-headline', 'cv-subtext', 'cv-number', 'cv-before', 'cv-after', 'cv-caption']) {
    $(id).addEventListener('input', scheduleCvPreview);
  }
  // S23B: context-preview scale slider (range clamped by the engine contract)
  // + context-pack export
  const cvScale = $('cv-context-scale');
  cvScale.min = String(COVER_CONTEXT_SCALE_RANGE.min);
  cvScale.max = String(COVER_CONTEXT_SCALE_RANGE.max);
  cvScale.step = '0.25';
  cvScale.value = String(cvContextScale);
  cvScale.addEventListener('input', () => {
    const { min, max } = COVER_CONTEXT_SCALE_RANGE;
    let v = Number(cvScale.value);
    if (!Number.isFinite(v)) v = COVER_CONTEXT_DEFAULT_SCALE;
    cvContextScale = Math.min(max, Math.max(min, v));
    updateCvScaleLabel();
    drawCvContextMockup();
  });
  $('cv-pack-export').addEventListener('click', exportContextPack);
}

// ---------- 🖼 Covers: context previews (Sprint 23B, GUI half) ----------
// The GUI half of the S23-A context engine: a CONTEXT PREVIEW row inside the
// Covers modal paints the LIVE cover plan into platform mockups (YouTube feed
// row / sidebar tile / search row, IG profile grid, Reels grid) via the pure
// helpers coverContextFrame (chrome geometry), coverThumbRect (crop-rule
// source rect) and coverMockupSteps (paint order). Mockup layering:
//   backdrop (platform surface + brand chrome strip)
//   -> grid neighbours (dimmed placeholder cells, grid contexts only)
//   -> cover (the plan rendered FULL-SIZE offscreen, then source-rect sampled
//      into the thumb via drawImage - the crop rule decides the source rect)
//   -> thumb outline (accent ring on grid highlight cells, subtle on rows)
//   -> text bars (grey placeholder rects from the registry textLines).
// EXPORT CONTEXT PACK: every A/B variant (or the live cover when no set was
// generated yet) x the selected context (or all five) rendered at FULL
// resolution and cropped by the context rule - slug-safe names via
// contextPackNames, saved through window.api.saveCard like every other covers
// export; one bad variant/context never sinks the batch.

let cvContextId = 'youtubeFeed';
let cvContextScale = COVER_CONTEXT_DEFAULT_SCALE;

// Chip label keys, one per context id. Deliberately a table rather than a
// 'covers.ctx.' + id concatenation: the static i18n extractors only see whole
// t() literals, and tests/covers.test.mjs pins these five keys in BOTH
// catalogs instead (S23B chip-label test).
const CV_CTX_I18N = {
  youtubeFeed: 'covers.ctx.youtubeFeed',
  youtubeSidebar: 'covers.ctx.youtubeSidebar',
  youtubeSearch: 'covers.ctx.youtubeSearch',
  igGrid: 'covers.ctx.igGrid',
  reelsGrid: 'covers.ctx.reelsGrid'
};

// Select a context chip id (unknown ids are refused - the chips are the only
// legitimate source). Returns whether the selection applied.
function setCvContext(id) {
  if (!COVER_CONTEXT_IDS.includes(id)) return false;
  if (cvContextId === id) return true;
  cvContextId = id;
  renderCvContextChips();
  drawCvContextMockup();
  return true;
}

function renderCvContextChips() {
  const host = $('cv-context-chips');
  if (!host) return;
  host.textContent = '';
  for (const id of COVER_CONTEXT_IDS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'cv-ctx-chip' + (cvContextId === id ? ' active' : '');
    b.setAttribute('aria-pressed', cvContextId === id ? 'true' : 'false');
    b.textContent = t(CV_CTX_I18N[id]);
    b.addEventListener('click', () => setCvContext(id));
    host.appendChild(b);
  }
}

function updateCvScaleLabel() {
  const el = $('cv-context-scale-val');
  if (el) el.textContent = `${cvContextScale}×`;
}

// Rounded-rect path helper (arcTo - no reliance on ctx.roundRect).
function cvMockupPath(ctx, x, y, w, h, r) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

// Layer 1: the platform chrome - a surface card with a brand strip on top
// (YouTube red / Instagram gradient, clipped to the card corners).
function cvPaintMockupBackdrop(ctx, frame) {
  const { w, h } = frame;
  ctx.clearRect(0, 0, w, h);
  const radius = Math.min(10, w / 8, h / 8);
  cvMockupPath(ctx, 0.5, 0.5, w - 1, h - 1, radius);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.strokeStyle = '#dcdce2';
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.save();
  cvMockupPath(ctx, 0.5, 0.5, w - 1, h - 1, radius);
  ctx.clip();
  const stripH = Math.max(2, Math.round(2 * cvContextScale));
  if (cvContextId.startsWith('youtube')) {
    ctx.fillStyle = '#ff4e45';
    ctx.fillRect(0, 0, w, stripH);
  } else {
    const g = ctx.createLinearGradient(0, 0, w, 0);
    g.addColorStop(0, '#feda75');
    g.addColorStop(0.5, '#d62976');
    g.addColorStop(1, '#962fbf');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, stripH);
  }
  ctx.restore();
}

// Layer 2 (grid contexts only): the dimmed neighbour cells around the cover.
function cvPaintMockupNeighbors(ctx) {
  const grid = coverGridCells(cvContextId, cvContextScale);
  for (const c of grid.cells) {
    if (c.highlight) continue; // the cover step paints the highlight cell
    cvMockupPath(ctx, c.x, c.y, c.w, c.h, 4);
    ctx.fillStyle = '#ededf1';
    ctx.fill();
    ctx.strokeStyle = '#e2e2e8';
    ctx.lineWidth = 1;
    ctx.stroke();
    // dimmed content glyph: a small rounded block suggesting "another post"
    const gw = Math.round(c.w * 0.42), gh = Math.round(c.h * 0.42);
    cvMockupPath(ctx, c.x + (c.w - gw) / 2, c.y + (c.h - gh) / 2, gw, gh, 3);
    ctx.fillStyle = '#dfdfe6';
    ctx.fill();
  }
}

// Layer 3: the LIVE cover plan inside the thumb rect. The plan renders
// full-size offscreen (paintCoverPlan, image layer included), then the crop
// rule's source rect (coverThumbRect) is sampled into the thumb - for 'full'
// contexts that is the entire plan; grid contexts sample the centred square /
// 9:16 strip. Aspect mismatch (e.g. a 4:5 plan in a 16:9 row context) simply
// stretches: the engine's crop contract owns that choice, the mockup shows it.
function cvPaintMockupCover(ctx, thumb) {
  const plan = cvPaintedPlan(cvCurrentPlan());
  const rect = coverThumbRect(plan, cvContextId);
  const s = rect.source;
  cvMockupPath(ctx, thumb.x, thumb.y, thumb.w, thumb.h, 4);
  ctx.fillStyle = '#f1f1f4'; // base plate: never bare chrome under the cover
  ctx.fill();
  const full = cvRenderPlanCanvas(plan);
  if (full && s.w > 0 && s.h > 0) {
    ctx.save();
    cvMockupPath(ctx, thumb.x, thumb.y, thumb.w, thumb.h, 4);
    ctx.clip();
    ctx.drawImage(full, s.x, s.y, s.w, s.h, thumb.x, thumb.y, thumb.w, thumb.h);
    ctx.restore();
  }
}

// Layer 4: the thumb outline - an accent ring on grid highlight cells (the
// crop indicator: neighbours are dimmed around it), a subtle frame on rows.
function cvPaintMockupOutline(ctx, thumb, isGrid) {
  cvMockupPath(ctx, thumb.x + 0.5, thumb.y + 0.5, thumb.w - 1, thumb.h - 1, 4);
  if (isGrid) {
    ctx.strokeStyle = 'rgba(255, 92, 147, .95)';
    ctx.lineWidth = 2;
  } else {
    ctx.strokeStyle = 'rgba(20, 20, 30, .22)';
    ctx.lineWidth = 1;
  }
  ctx.stroke();
}

// Layer 5 (row contexts only): grey placeholder bars for the registry
// textLines - the first line (the title) reads slightly darker.
function cvPaintMockupTextBars(ctx, textLines) {
  textLines.forEach((t, i) => {
    cvMockupPath(ctx, t.x, t.y, t.w, t.h, Math.min(t.h / 2, 4));
    ctx.fillStyle = i === 0 ? '#c9c9d2' : '#e0e0e7';
    ctx.fill();
  });
}

// Paint the whole mockup: canvas sized by coverContextFrame(cvContextId,
// cvContextScale), layers walked in coverMockupSteps order.
function drawCvContextMockup() {
  const cv = $('cv-context-canvas');
  if (!cv) return;
  const info = coverContextFrame(cvContextId, cvContextScale);
  cv.width = info.frame.w;
  cv.height = info.frame.h;
  const ctx = cv.getContext('2d');
  const order = coverMockupSteps(cvContextId);
  const isGrid = order.steps.includes('grid-neighbors');
  for (const step of order.steps) {
    if (step === 'backdrop') cvPaintMockupBackdrop(ctx, info.frame);
    else if (step === 'grid-neighbors') cvPaintMockupNeighbors(ctx);
    else if (step === 'cover') cvPaintMockupCover(ctx, info.thumb);
    else if (step === 'thumb-outline') cvPaintMockupOutline(ctx, info.thumb, isGrid);
    else if (step === 'text-bars') cvPaintMockupTextBars(ctx, info.textLines);
  }
}

// ---------- context-pack export ----------
// One pack PNG: the plan rendered at FULL platform size, then the context's
// crop-rule source rect sampled out at full resolution (e.g. the centred
// 720x720 square of a 1280x720 cover for igGrid).
function cvRenderContextImage(plan, contextId) {
  const full = cvRenderPlanCanvas(plan);
  if (!full) return null;
  const rect = coverThumbRect(plan, contextId);
  const s = rect.source;
  if (!(s.w > 0 && s.h > 0)) return null;
  const cw = Math.max(1, Math.round(s.w));
  const ch = Math.max(1, Math.round(s.h));
  const out = document.createElement('canvas');
  out.width = cw;
  out.height = ch;
  out.getContext('2d').drawImage(full, s.x, s.y, s.w, s.h, 0, 0, cw, ch);
  try {
    return out.toDataURL('image/png');
  } catch (e) {
    return null;
  }
}

async function exportContextPack() {
  const scopeSel = $('cv-pack-scope');
  const scope = scopeSel && scopeSel.value === 'all' ? 'all' : 'selected';
  const contextIds = scope === 'all' ? [...COVER_CONTEXT_IDS] : [cvContextId];
  // No generated A/B set yet? The live cover rides as a single variant
  // (contextPackNames accepts single-entry sets; the letter falls back to A).
  const entries = cvVariants.length ? cvVariants : [{ name: 'Cover A', plan: cvCurrentPlan() }];
  const btn = $('cv-pack-export');
  btn.disabled = true;
  let saved = 0;
  try {
    if (cvFrameData) await cvImageReady(cvFrameImage(cvFrameData));
    for (const ctxId of contextIds) {
      const names = contextPackNames(entries, ctxId);
      for (let i = 0; i < entries.length; i++) {
        try {
          // one bad variant/context never sinks the batch
          const dataUrl = cvRenderContextImage(cvPaintedPlan(entries[i].plan), ctxId);
          if (!dataUrl) continue;
          const p = await window.api.saveCard(dataUrl, names[i]);
          if (p) saved++;
        } catch (e) { /* isolated per file */ }
      }
    }
    if (saved) {
      toast(saved === 1 ? t('covers.pack.saved.one') : t('covers.pack.saved', { n: saved }), 'good', 4600);
      setStatus(saved === 1 ? t('covers.pack.status.one') : t('covers.pack.status', { n: saved }));
    } else {
      toast(t('covers.pack.none'), 'warn');
    }
  } finally {
    btn.disabled = false;
  }
}

// ---------- 💬 Review & Feedback Lite (Sprint 17B, GUI half) ----------
// The GUI half of the shipped feedback.js engine: the 💬 dialog is the rich
// home for review feedback that the S17-A CLI marker ride-along could not be
// (marker labels truncate at 120 chars via reviewMarkerLabel; the project
// comment store holds the full 500-char text, persists annotations and
// dedupes review-file imports). The CLI feedback-import keeps writing 💬
// MARKERS - they stay jump-compat (clicking one seeks) - see store.js for the
// relationship. CARRIED GAPS closed here: (1) full text in project.comments,
// (2) annotations persisted on the comment, (3) importReviewComments dedupes
// r3-time + author + text, so re-importing a review file is a no-op.
//
// FRAME-GRAB DECISION — video seeking is async (preview.js paintClip sets
// currentTime and repaints on 'seeked', with follow-up passes on its
// repaintSoon schedule: rAF + ~90ms + ~280ms), so a frame at a comment time
// cannot be grabbed synchronously like useCurrentFrame does. rvGrabFrameAt()
// pauses, seeks, waits out that schedule (2 rAF + ~330ms) and only then calls
// preview.frameDataUrl, which re-renders synchronously at the playhead.
// DOCUMENTED HEURISTIC: a very slow decoder may deliver the frame a beat
// late; the settle window mirrors the engine's own repaint schedule, and the
// playhead is restored afterwards so the user never loses their place.
//
// BLUR TECHNIQUE — ctx.filter='blur(Npx)' region redraw: the zone plus a
// 1.5x-radius padding ring (so the blur samples real neighbours instead of a
// transparent edge) is drawn back over itself through the filter, clipped to
// the zone. When the canvas filter is unavailable the op falls back to a
// PIXELATED downscale (zone drawn to a tiny canvas, scaled back up with
// smoothing off) - the content is still hidden either way.
//
// EXPORT PATHS — review JSON: util.js download() (blob + a.click(), the
// caption-export pattern). PNGs (annotated frames, contact sheet):
// window.api.saveCard (the covers / title-card canvas→PNG→file path, cards
// folder) because util.js download() is text-only. Contact sheet: ONE PNG -
// cells from contactSheetLayout at the project aspect, captions as an
// overlay strip on each cell (the layout's cells are frame-sized; an
// HTML-style caption row under each cell is not available - deferred).
// Annotation geometry: every op coord is a fraction of the frame (0..1), the
// ONE coordinate space shared with the CLI's headless review pipeline. Text
// ops anchor their top-left at (x, y) (documented choice - the engine does
// not prescribe an anchor).

let rvFrameBusy = false;   // annotated-frame export guard
let rvSheetBusy = false;   // contact-sheet export guard

function rvComments() {
  return Array.isArray(state.project.comments) ? state.project.comments : [];
}

// Deterministic display order: time, then author, then text (the store keeps
// this order; the copy+sort defends against hand-edited project files).
function rvSorted() {
  return [...rvComments()].sort((a, b) =>
    (a.time - b.time) ||
    (a.author < b.author ? -1 : a.author > b.author ? 1 : 0) ||
    (a.text < b.text ? -1 : a.text > b.text ? 1 : 0));
}

function updateRvCounters() {
  const pairs = [
    ['rv-author', 'rv-author-count', FEEDBACK_LIMITS.author],
    ['rv-label', 'rv-label-count', FEEDBACK_LIMITS.label],
    ['rv-text', 'rv-text-count', FEEDBACK_LIMITS.text]
  ];
  for (const [id, spanId, max] of pairs) {
    const el = $(id), span = $(spanId);
    if (!el || !span) continue;
    const n = [...el.value].length; // code points, like the engine's caps
    span.textContent = `${n} / ${max}`;
    span.classList.toggle('over', n > max);
  }
}

function rvReviewName(suffix) {
  return (state.project.name || 'review').replace(/[\\/:*?"<>|]+/g, '-') + suffix;
}

function renderReviewList() {
  const host = $('rv-list');
  const empty = $('rv-empty');
  const pill = $('rv-count-pill');
  const ph = $('rv-playhead');
  if (!host) return;
  const comments = rvSorted();
  if (ph) ph.textContent = t('review.playhead', { tc: fmtTC(state.playhead, state.project.fps) });
  host.textContent = '';
  if (pill) pill.textContent = comments.length ? (comments.length === 1 ? t('review.pins.one') : t('review.pins.many', { n: comments.length })) : '';
  if (!comments.length) {
    if (empty) empty.classList.remove('hidden');
    return;
  }
  if (empty) empty.classList.add('hidden');
  const fps = state.project.fps;
  // the pin nearest the playhead (default 0.5s window) reads as "current"
  const near = new Set(getCommentsAt(state.playhead).map(c => c.id));
  for (const c of comments) {
    const row = document.createElement('div');
    row.className = 'rv-row' + (near.has(c.id) ? ' active' : '');
    row.setAttribute('role', 'listitem'); // S19-B: #rv-list is role="list"
    const head = document.createElement('div');
    head.className = 'rv-row-head';
    const time = document.createElement('span');
    time.className = 'rv-time';
    time.textContent = fmtTC(c.time, fps);
    const who = document.createElement('span');
    who.className = 'rv-who';
    who.textContent = [c.author, c.label].filter(s => typeof s === 'string' && s.trim()).join(' · ') || t('review.comment.fallback');
    head.append(time, who);
    const annCount = Array.isArray(c.annotations) ? c.annotations.length : 0;
    if (annCount) {
      const chip = document.createElement('span');
      chip.className = 'rv-ann-chip';
      chip.textContent = `🖍 ${annCount}`;
      chip.title = annCount === 1 ? t('review.ann.title.one') : t('review.ann.title.many', { n: annCount });
      head.appendChild(chip);
    }
    const body = document.createElement('div');
    body.className = 'rv-text';
    body.textContent = typeof c.text === 'string' ? c.text : '';
    const actions = document.createElement('div');
    actions.className = 'rv-row-actions';
    const jump = document.createElement('button');
    jump.className = 'mini pill';
    jump.type = 'button';
    jump.textContent = t('review.jump');
    jump.title = t('review.jump.title');
    jump.addEventListener('click', () => setPlayhead(c.time));
    const shot = document.createElement('button');
    shot.className = 'mini pill';
    shot.type = 'button';
    shot.textContent = annCount ? t('review.frame.annotated') : t('review.frame.plain');
    shot.title = annCount
      ? t('review.frame.annotated.title')
      : t('review.frame.plain.title');
    shot.addEventListener('click', () => { rvExportAnnotatedFrame(c); });
    const del = document.createElement('button');
    del.className = 'mini close rv-del';
    del.type = 'button';
    del.textContent = '✕';
    del.title = t('review.delete.title');
    del.setAttribute('aria-label', t('review.delete.aria', { tc: fmtTC(c.time, fps) }));
    del.addEventListener('click', () => {
      if (removeComment(c.id)) {
        renderReviewList();
        toast(t('review.removed'), 'info', 1800);
      }
    });
    actions.append(jump, shot, del);
    row.append(head, body, actions);
    host.appendChild(row);
  }
}

function addReviewComment() {
  const rawText = $('rv-text').value;
  const text = rawText.trim();
  if (!text) { toast(t('review.needtext'), 'warn'); return; }
  if ([...text].length > FEEDBACK_LIMITS.text) {
    toast(t('review.truncated', { max: FEEDBACK_LIMITS.text }), 'warn');
  }
  const comment = addComment({
    time: state.playhead,
    author: $('rv-author').value,
    label: $('rv-label').value,
    text
  });
  if (!comment) { toast(t('review.cap', { max: FEEDBACK_LIMITS.pins }), 'warn', 4200); return; }
  $('rv-text').value = '';
  updateRvCounters();
  renderReviewList();
  toast(t('review.pinned', { tc: fmtTC(comment.time, state.project.fps) }), 'good', 2400);
  setStatus(t('review.pinned.status', { tc: fmtTC(comment.time, state.project.fps) }));
}

// ---------- review JSON export / import ----------
function exportReviewJSON() {
  const comments = rvSorted();
  if (!comments.length) { toast(t('review.export.none'), 'warn'); return; }
  const { doc, warnings } = buildReviewDocument(comments, { project: state.project.name });
  const name = rvReviewName('-review.json');
  download(name, JSON.stringify(doc, null, 2));
  toast(doc.comments.length === 1 ? t('review.exported.one', { name }) : t('review.exported.many', { n: doc.comments.length, name }), 'good', 4200);
  for (const w of warnings.slice(0, 3)) toast(w, 'warn', 5200);
  setStatus(t('review.exported.status', { name }));
}

async function importReviewJSON(file) {
  let text;
  try {
    text = await file.text();
  } catch (e) {
    toast(t('review.readfail'), 'bad');
    return;
  }
  const { doc, errors, warnings } = parseReviewDocument(text);
  if (!doc) {
    toast(t('review.parsefail', { err: errors[0] || t('review.parsefail.unknown') }), 'bad', 6200);
    for (const err of errors.slice(1, 3)) toast(err, 'bad', 6200);
    return;
  }
  const dur = timelineDuration();
  const res = importReviewComments(doc, dur > 0 ? { projectDuration: dur } : {});
  const kind = res.imported ? 'good' : 'warn';
  toast(
    (res.imported === 1 ? t('review.imported.one') : t('review.imported.many', { n: res.imported })) +
    (res.skipped ? (res.skipped === 1 ? t('review.imported.dups.one') : t('review.imported.dups.many', { n: res.skipped })) : ''),
    kind, 5200
  );
  for (const w of res.warnings.slice(0, 4)) toast(w, 'warn', 5600);
  if (res.warnings.length > 4) {
    toast(res.warnings.length - 4 === 1 ? t('review.morewarnings.one') : t('review.morewarnings.many', { n: res.warnings.length - 4 }), 'warn', 5600);
  }
  renderReviewList();
  setStatus(res.imported === 1 ? t('review.imported.status.one') : t('review.imported.status.many', { n: res.imported }));
}

// ---------- annotated frame export ----------
function rvSleep(ms) { return new Promise(r => setTimeout(r, ms)); }
function rvNextFrame() { return new Promise(r => requestAnimationFrame(() => r())); }

// Pause + seek to `t`, wait out preview.js's repaintSoon schedule, then grab
// synchronously. Returns the frame dataURL (or null), leaving the playhead AT
// `t` - callers restore it. See the FRAME-GRAB DECISION note above.
async function rvGrabFrameAt(t) {
  preview.pause();
  setPlayhead(Math.max(0, t));
  await rvNextFrame();
  await rvNextFrame();
  await rvSleep(330); // repaintSoon's last follow-up pass lands at ~280ms
  const prevSafe = state.safeZones; // guides must never bake in (saveFrame pattern)
  let data = null;
  try {
    state.safeZones = false;
    data = preview.frameDataUrl('image/png');
  } finally {
    state.safeZones = prevSafe;
  }
  return data;
}

function rvLoadImage(src) {
  return new Promise(resolve => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

// Draw one annotation op set on a W x H canvas (fraction coords x frame size).
// Arrow: pink shaft + solid head. Text: white with a dark outline, top-left
// anchored. Rect: gold zone outline. Blur: region redraw (see the header
// note - ctx.filter with a pixelated-downscale fallback).
function rvDrawAnnotations(ctx, ops, W, H) {
  if (!Array.isArray(ops)) return;
  const lw = Math.max(2, H * 0.006);
  for (const op of ops) {
    if (!op || typeof op !== 'object') continue;
    if (op.kind === 'arrow') {
      const x1 = op.x1 * W, y1 = op.y1 * H, x2 = op.x2 * W, y2 = op.y2 * H;
      ctx.save();
      ctx.strokeStyle = '#FF3D7F';
      ctx.fillStyle = '#FF3D7F';
      ctx.lineWidth = lw;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
      const ang = Math.atan2(y2 - y1, x2 - x1);
      const head = Math.max(8, lw * 4);
      ctx.beginPath();
      ctx.moveTo(x2, y2);
      ctx.lineTo(x2 - head * Math.cos(ang - 0.46), y2 - head * Math.sin(ang - 0.46));
      ctx.lineTo(x2 - head * Math.cos(ang + 0.46), y2 - head * Math.sin(ang + 0.46));
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    } else if (op.kind === 'text' && op.text) {
      ctx.save();
      const size = Math.max(8, (Number(op.size) || 0.05) * H); // size: fraction of frame height
      ctx.font = `700 ${size}px Fredoka, Nunito, 'Segoe UI', sans-serif`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top'; // x,y anchor the block's top-left (documented)
      ctx.lineWidth = Math.max(2, size * 0.12);
      ctx.lineJoin = 'round';
      ctx.strokeStyle = 'rgba(23,20,28,.85)';
      ctx.fillStyle = '#FFFFFF';
      ctx.strokeText(op.text, op.x * W, op.y * H);
      ctx.fillText(op.text, op.x * W, op.y * H);
      ctx.restore();
    } else if (op.kind === 'rect') {
      ctx.save();
      ctx.strokeStyle = '#FFC94D';
      ctx.lineWidth = lw;
      ctx.strokeRect(op.x * W, op.y * H, op.w * W, op.h * H);
      ctx.restore();
    } else if (op.kind === 'blur') {
      rvBlurRegion(ctx, op, W, H);
    }
  }
}

function rvBlurRegion(ctx, op, W, H) {
  const zx = op.x * W, zy = op.y * H, zw = op.w * W, zh = op.h * H;
  if (!(zw > 0 && zh > 0)) return;
  const px = Math.max(1, (Number(op.radius) || 0.05) * W); // radius: fraction of frame width
  ctx.save();
  ctx.beginPath();
  ctx.rect(zx, zy, zw, zh);
  ctx.clip();
  let filterOk = false;
  try {
    ctx.filter = `blur(${px}px)`;
    filterOk = ctx.filter !== 'none'; // supported canvases echo the set value
  } catch (e) { filterOk = false; }
  if (filterOk) {
    // pad ring so the blur samples real neighbours, not a transparent edge
    const pad = Math.ceil(px * 1.5) + 2;
    const sx = Math.max(0, zx - pad), sy = Math.max(0, zy - pad);
    const sw = Math.min(W, zx + zw + pad) - sx;
    const sh = Math.min(H, zy + zh + pad) - sy;
    if (sw > 0 && sh > 0) ctx.drawImage(ctx.canvas, sx, sy, sw, sh, sx, sy, sw, sh);
  } else {
    // fallback: pixelated downscale - block size tracks the blur radius
    const scale = Math.max(2, Math.round(px / 3));
    const tw = Math.max(1, Math.ceil(zw / scale));
    const th = Math.max(1, Math.ceil(zh / scale));
    const small = document.createElement('canvas');
    small.width = tw;
    small.height = th;
    const sctx = small.getContext('2d');
    sctx.drawImage(ctx.canvas, zx, zy, zw, zh, 0, 0, tw, th);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(small, 0, 0, tw, th, zx, zy, zw, zh);
    ctx.imageSmoothingEnabled = true;
  }
  ctx.filter = 'none';
  ctx.restore();
}

async function rvExportAnnotatedFrame(comment) {
  if (!comment || rvFrameBusy) return;
  rvFrameBusy = true;
  const prevPlayhead = state.playhead;
  try {
    setStatus(t('review.grabbing', { tc: fmtTC(comment.time, state.project.fps) }));
    const dataUrl = await rvGrabFrameAt(comment.time);
    if (!dataUrl) { toast(t('toast.framerenderfail'), 'bad'); return; }
    const img = await rvLoadImage(dataUrl);
    if (!img) { toast(t('review.framedecodefail'), 'bad'); return; }
    const W = state.project.width, H = state.project.height;
    const cv = document.createElement('canvas');
    cv.width = W;
    cv.height = H;
    const ctx = cv.getContext('2d');
    ctx.drawImage(img, 0, 0, W, H);
    const ops = Array.isArray(comment.annotations) ? comment.annotations : [];
    rvDrawAnnotations(ctx, ops, W, H);
    const out = cv.toDataURL('image/png');
    const name = rvReviewName(`-review-${fmtTC(comment.time, state.project.fps).replace(/:/g, '-')}.png`);
    const p = await window.api.saveCard(out, name);
    if (p) {
      toast(t('review.ann.saved', { name }), 'good', 4200);
      setStatus(t('review.ann.exported', { name }));
    }
  } catch (e) {
    toast(t('review.ann.exportfail', { message: e.message }), 'bad', 5200);
  } finally {
    setPlayhead(prevPlayhead); // the user never loses their place
    rvFrameBusy = false;
  }
}

// ---------- contact sheet ----------
// ONE PNG: a frame at every comment time in a contactSheetLayout grid (cells
// keep the project aspect), each captioned "author · label · timecode" on an
// overlay strip. Sequential grabs with a status-bar progress note - a 100-pin
// review takes ~35s of decode settling; the button stays disabled meanwhile.
async function rvExportContactSheet() {
  const comments = rvSorted();
  if (!comments.length) { toast(t('review.sheet.none'), 'warn'); return; }
  if (rvSheetBusy) return;
  rvSheetBusy = true;
  const btn = $('rv-sheet');
  btn.disabled = true;
  const prevPlayhead = state.playhead;
  try {
    const W = state.project.width, H = state.project.height;
    const frameW = 1600; // sheet base width; the layout keeps the cell aspect
    const layout = contactSheetLayout({
      count: comments.length,
      frameW,
      frameH: frameW * (H / Math.max(1, W)),
      gap: 8,
      margin: 16
    });
    const cv = document.createElement('canvas');
    cv.width = Math.ceil(layout.width);
    cv.height = Math.ceil(layout.height);
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, cv.width, cv.height);
    for (let i = 0; i < comments.length; i++) {
      const c = comments[i];
      const cell = layout.cells[i];
      if (!cell) continue;
      setStatus(t('review.sheet.progress', { i: i + 1, total: comments.length }));
      const dataUrl = await rvGrabFrameAt(c.time);
      const img = dataUrl ? await rvLoadImage(dataUrl) : null;
      ctx.fillStyle = img ? '#17141C' : '#FFF0F7'; // undecodable cell: blush placeholder
      ctx.fillRect(cell.x, cell.y, cell.w, cell.h);
      if (img) ctx.drawImage(img, cell.x, cell.y, cell.w, cell.h);
      // caption strip (overlay - documented choice: layout cells are
      // frame-sized, there is no caption row to hang text under)
      const caption = [c.author, c.label].filter(s => typeof s === 'string' && s.trim()).join(' · ');
      const text = (caption ? caption + ' · ' : '') + fmtTC(c.time, state.project.fps);
      const stripH = Math.max(14, cell.h * 0.2);
      ctx.fillStyle = 'rgba(23,20,28,.72)';
      ctx.fillRect(cell.x, cell.y + cell.h - stripH, cell.w, stripH);
      ctx.fillStyle = '#FFFFFF';
      ctx.font = `700 ${Math.max(9, stripH * 0.5)}px Nunito, 'Segoe UI', sans-serif`;
      ctx.textBaseline = 'middle';
      ctx.fillText(text.slice(0, 60), cell.x + 6, cell.y + cell.h - stripH / 2 + 0.5);
      ctx.textBaseline = 'alphabetic';
    }
    const out = cv.toDataURL('image/png');
    const name = rvReviewName('-contact-sheet.png');
    const p = await window.api.saveCard(out, name);
    if (p) {
      toast(comments.length === 1 ? t('review.sheet.saved.one', { name }) : t('review.sheet.saved.many', { n: comments.length, name }), 'good', 5200);
      setStatus(t('review.sheet.exported', { name }));
    }
  } catch (e) {
    toast(t('review.sheet.failed', { message: e.message }), 'bad', 5600);
  } finally {
    setPlayhead(prevPlayhead);
    rvSheetBusy = false;
    btn.disabled = false;
  }
}

function openReview() {
  if (!state.project) return;
  $('review-modal').classList.remove('hidden');
  updateRvCounters();
  renderReviewList();
}

function wireReview() {
  $('btn-review').addEventListener('click', openReview);
  $('rv-close').addEventListener('click', () => $('review-modal').classList.add('hidden'));
  $('rv-done').addEventListener('click', () => $('review-modal').classList.add('hidden'));
  $('rv-add').addEventListener('click', addReviewComment);
  $('rv-export').addEventListener('click', exportReviewJSON);
  $('rv-sheet').addEventListener('click', rvExportContactSheet);
  $('rv-import').addEventListener('click', () => $('rv-file').click());
  $('rv-file').addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = ''; // the same file can be re-imported after an edit
    if (file) importReviewJSON(file);
  });
  for (const id of ['rv-author', 'rv-label', 'rv-text']) {
    $(id).addEventListener('input', updateRvCounters);
  }
  // keep the pin list fresh while the dialog is open (the multicam
  // on('selection') precedent): store changes re-render the list
  on('change', () => {
    if (!$('review-modal').classList.contains('hidden')) renderReviewList();
  });
  on('review-open', openReview); // timeline context-menu entry
}

// ---------- timeline rename dialog (task-45: the prompt() replacement) ----
// The timeline context menu's "Rename Marker…" / "Rename Track…" items used
// to call window.prompt(), which Electron does not support - it throws
// "prompt() is not supported" (verified on this build), so BOTH menu items
// were dead. They now emit 'rename-marker' / 'rename-track' (the 'review-open'
// ctx-menu -> dialog route) and ONE modal - reused for both targets - collects
// the new name: pre-filled input, Enter confirms, Esc/cancel closes, confirm
// applies. The dialog is created at runtime here (index.html is out of this
// task's write scope) and joins the S19-B modal focus manager automatically:
// wireRenameDialog() runs BEFORE wireModalFocus() in boot(), so the MutationObserver
// sees the root, moves focus to [data-autofocus] on open (the input) and runs
// the restore chain on close (the invoking ctx item is already hidden by then -
// renderCtxMenu hides the menu before the action fires - so the house fallback
// chain, same as every other ctx-menu dialog, takes over).
// Length contract (READ from store.js / validate.js, mirrored client-side):
//   - marker labels slice at 120 chars in BOTH store.updateMarker and
//     validate.js, so the input carries maxLength=120 in marker mode;
//   - track names carry NO length cap anywhere in the contract (validate.js
//     only requires a non-empty string), so track mode is uncapped.
// Empty/whitespace input is rejected with a warn toast and keeps the dialog
// open (the bulk-modal "type a value first" pattern); an unchanged name
// closes silently without burning an undo step.
const RENAME_MARKER_LABEL_MAX = 120; // store.updateMarker + validate.js both slice at 120

let renameDlg = null; // { root, title, labelText, input, confirmBtn, cancelBtn, closeBtn, mode, targetId }

function buildRenameDialog() {
  const root = document.createElement('div');
  root.id = 'rename-modal';
  root.className = 'modal hidden';
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');

  const box = document.createElement('div');
  box.className = 'modal-box';

  const titleRow = document.createElement('div');
  titleRow.className = 'modal-title';
  const title = document.createElement('span');
  title.id = 'rename-title';
  const closeBtn = document.createElement('button');
  closeBtn.id = 'rename-close';
  closeBtn.className = 'mini close';
  closeBtn.type = 'button';
  closeBtn.textContent = '✕';
  titleRow.append(title, closeBtn);

  const body = document.createElement('div');
  body.className = 'modal-body';
  // label.fld.wide + for= wiring: the existing .fld CSS styles the input, and
  // the label gives it an accessible name (same shape as #bulk-input-row).
  const label = document.createElement('label');
  label.className = 'fld wide';
  label.id = 'rename-label';
  label.setAttribute('for', 'rename-input');
  const labelText = document.createElement('span');
  const input = document.createElement('input');
  input.type = 'text';
  input.id = 'rename-input';
  input.spellcheck = false;
  input.setAttribute('data-autofocus', '');
  label.append(labelText, input);
  body.appendChild(label);

  const actions = document.createElement('div');
  actions.className = 'modal-actions';
  const cancelBtn = document.createElement('button');
  cancelBtn.id = 'rename-cancel';
  cancelBtn.className = 'tbtn';
  cancelBtn.type = 'button';
  const confirmBtn = document.createElement('button');
  confirmBtn.id = 'rename-confirm';
  confirmBtn.className = 'tbtn accent big';
  confirmBtn.type = 'button';
  actions.append(cancelBtn, confirmBtn);

  box.append(titleRow, body, actions);
  root.appendChild(box);
  document.body.appendChild(root);

  renameDlg = { root, title, labelText, input, confirmBtn, cancelBtn, closeBtn, mode: null, targetId: null };

  closeBtn.addEventListener('click', closeRenameDialog);
  cancelBtn.addEventListener('click', closeRenameDialog);
  confirmBtn.addEventListener('click', applyRenameDialog);
  // The org-token input precedent (app.js): keep global shortcuts - incl. Esc -
  // out of the input; Enter confirms, Escape cancels. Esc from the dialog's
  // buttons reaches the wireKeys sweep instead (which closes this dialog too).
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); applyRenameDialog(); }
    else if (e.key === 'Escape') { e.preventDefault(); closeRenameDialog(); }
  });
}

// JS-owned per-mode copy keys (the BULK_ORG_COPY pattern): the dialog re-reads
// the catalog on every open, so a locale switch is picked up next time.
const RENAME_COPY = {
  marker: { title: 'rename.marker.title', label: 'rename.marker.label' },
  track: { title: 'rename.track.title', label: 'rename.track.label' },
  // Sprint 54B (task-97): macroNew names a recording session at ● Record
  // (prefilled, confirm = start); macro renames a library entry. The copy
  // keys ride the macro.* namespace - the task-45 rename.* drift guard owns
  // the documented rename key set.
  macroNew: { title: 'macro.new.title', label: 'macro.name.label' },
  macro: { title: 'macro.rename.title', label: 'macro.name.label' },
  // Sprint 58B (task-101): the chain library renames an entry (the library
  // key IS the name - serializeChainLibrary keys entries by name).
  chain: { title: 'chain.rename.dialog.title', label: 'chain.rename.dialog.label' }
};

function openRenameDialog(mode, payload) {
  if (!renameDlg || !payload || !payload.id) return;
  const d = renameDlg;
  d.mode = mode;
  d.targetId = payload.id;
  const isMarker = mode === 'marker';
  const copy = RENAME_COPY[mode];
  const title = t(copy.title);
  d.title.textContent = title;
  d.root.setAttribute('aria-label', title);
  d.labelText.textContent = t(copy.label);
  d.closeBtn.setAttribute('aria-label', t('rename.close.aria'));
  d.closeBtn.title = t('rename.close.title');
  d.cancelBtn.textContent = t('rename.cancel');
  d.confirmBtn.textContent = t('rename.confirm');
  // mirror the contract: cap the marker input at 120; track mode carries no
  // cap (removeAttribute, so no maxLength ambiguity in either mode)
  if (isMarker) d.input.maxLength = RENAME_MARKER_LABEL_MAX;
  else d.input.removeAttribute('maxlength');
  // Sprint 54B (task-97): the macro modes cap at the engine's MACRO_NAME_MAX
  // (the pair above stays byte-identical - the task-45 pin owns that shape).
  if (mode === 'macroNew' || mode === 'macro') d.input.maxLength = MACRO_NAME_MAX_UI;
  // Sprint 58B (task-101): the chain rename caps at CHAIN_LIMITS.name's mirror.
  if (mode === 'chain') d.input.maxLength = CHAIN_NAME_MAX_UI;
  d.input.value = String((isMarker ? payload.label : payload.name) || '');
  d.root.classList.remove('hidden');
  // The S19-B focus manager moves focus to [data-autofocus] on open (next
  // frame); this direct focus + select() mirrors what prompt() used to give.
  try { d.input.focus({ preventScroll: true }); d.input.select(); } catch (e) { /* never block on focus */ }
}

function closeRenameDialog() {
  if (!renameDlg) return;
  renameDlg.mode = null;
  renameDlg.targetId = null;
  renameDlg.root.classList.add('hidden');
}

function applyRenameDialog() {
  const d = renameDlg;
  if (!d || !d.mode) return;
  const next = String(d.input.value == null ? '' : d.input.value).trim();
  if (!next) { toast(t('rename.empty'), 'warn'); return; } // keep the dialog open
  if (d.mode === 'marker') {
    const current = (state.project.markers || []).find(m => m.id === d.targetId);
    if (!current) { closeRenameDialog(); return; } // gone while the dialog was open
    const label = next.slice(0, RENAME_MARKER_LABEL_MAX);
    if (label !== current.label) updateMarker(d.targetId, { label }); // store: pushHistory + emit('change')
    closeRenameDialog();
    return;
  }
  // Sprint 54B (task-97): macroNew starts a recording session under the typed
  // name (the engine validates + throws on junk; the start path toasts);
  // macro renames a library entry. The input already carries maxLength.
  if (d.mode === 'macroNew') {
    const name = next.slice(0, MACRO_NAME_MAX_UI);
    closeRenameDialog();
    beginMacroRecording(name);
    return;
  }
  if (d.mode === 'macro') {
    renameMacroEntry(d.targetId, next.slice(0, MACRO_NAME_MAX_UI));
    closeRenameDialog();
    return;
  }
  // Sprint 58B (task-101): chain renames the library entry (the key IS the
  // name; renameChainEntry guards empties + collisions + persists).
  if (d.mode === 'chain') {
    renameChainEntry(d.targetId, next.slice(0, CHAIN_NAME_MAX_UI));
    closeRenameDialog();
    return;
  }
  // track: the store has NO rename API - house pattern (renameMulticamGroup +
  // the pre-fix timeline handler): snapshot BEFORE the name changes, patch, emit.
  const track = getTrack(d.targetId);
  if (!track) { closeRenameDialog(); return; }
  if (next !== track.name) {
    pushHistory();
    track.name = next;
    emit('change');
  }
  closeRenameDialog();
}

function wireRenameDialog() {
  buildRenameDialog();
  on('rename-marker', (payload) => openRenameDialog('marker', payload));
  on('rename-track', (payload) => openRenameDialog('track', payload));
}

// ---------- ⚡ Shorts Factory (Sprint 7) + Repurposing 2.0 (Sprint 24B) ----------
// The GUI half of highlights.js / the CLI `shorts` command: score the current
// edit for postable moments (marker weights, scene-change clusters, beat
// alignment, silence penalties), then materialise each proposed short as its
// own video track. Planning is fully synchronous - scene data comes from the
// scenes.js session cache (populated by Scene cuts), silences from
// state.autoCut.byMedia (populated by Auto Cut) - so no ffmpeg is needed.
//
// Sprint 24B (task-53) layers the Repurposing Pipeline 2.0 (shortspipeline.js)
// on top: per-short "⚡ Make it a Short" one-click materialisation (reframe
// fit + caption style from the dialog controls, ONE history step) and a
// "📦 Export all shorts" batch that feeds planShortsBatch jobs into the S8
// export queue. Mechanism (documented per task-53): each batch job carries a
// PER-JOB PROJECT SNAPSHOT (shortJobSnapshot) through the queue's optional
// job.project opts pass (exporter.js enqueueExports/runJob) - the live
// timeline is never mutated by a batch export, and jobs without a snapshot
// render exactly as before. Target geometry is the engine's Shorts standard
// (1080x1920 @ 30, SHORT_PIPELINE_DEFAULTS); the dialog scope is fit +
// caption style, not resolution.
let shCount = 3;
let shTargetSec = 50;
let shLastPlan = null;
// Repurposing controls: shFitMode null = the engine default (blur when the
// project aspect differs from the 9:16 target, source fit when they match);
// 'blur'/'cover' override. shCaptionStyle is a presets.js style-id reference.
// Sprint 32B (task-68): shReframeBias is the S32-A crop-window bias
// ('left'|'center'|'right', highlights.js REFRAME_BIAS_IDS); 'center' is the
// default and persists across dialog opens (like the caption style, unlike
// the fit choice which resets to the engine default). It feeds
// buildShortExportPlan/planShortsBatch opts.reframeBias -> clip cropX and
// drives the per-row crop-window preview.
let shFitMode = null;
let shCaptionStyle = SHORT_PIPELINE_DEFAULTS.style;
let shReframeBias = 'center';
// Sprint 41 (task-80 item 5): the motion-aware bias state. 'auto' is a GUI
// chip state (never an engine bias id): while it is selected the pipeline
// opts omit reframeBias and ride the analysis hint as motionBias - the
// buildShortExportPlan S41 DEFAULT (user choice always wins: any of the
// three bias chips overrides it). shMotionHint is the last analysis result
// ('left'|'center'|'right'|null - null = no motion signal found); shMotionBusy
// guards the async ffmpeg analysis; shMotionRow is the runtime-built analysis
// row (index.html is out of the S41 write scope - the S33-B precedent).
let shMotionHint = null;
let shMotionBusy = false;
let shMotionRow = null;

// i18n key maps for the S32-B chip families (literal keys only - the i18n
// static scanner reads every single-quoted t() argument in this file).
const SH_BIAS_LABEL_KEYS = {
  left: 'shorts.bias.left', center: 'shorts.bias.center', right: 'shorts.bias.right'
};
const SH_COVER_LABEL_KEYS = {
  frame: 'shorts.cover.frame', card: 'shorts.cover.card', plan: 'shorts.cover.plan'
};
// The breakdown ledger's display labels, keyed by the S32-A ledger fields.
const SH_BD_LABEL_KEYS = {
  base: 'shorts.bd.base', markerWeight: 'shorts.bd.marker',
  sceneDensity: 'shorts.bd.scene', beatAlignment: 'shorts.bd.beat',
  silencePenalty: 'shorts.bd.silence', shortPenalty: 'shorts.bd.short'
};

function shortsOpts() {
  return {
    count: shCount,
    targetSec: shTargetSec,
    minSec: HIGHLIGHT_DEFAULTS.minSec,
    maxSec: HIGHLIGHT_DEFAULTS.maxSec,
    scenesByMedia: allSceneData(),      // {} until Scene cuts has analyzed
    silencesByMedia: state.autoCut.byMedia // {} until Auto Cut has analyzed
  };
}

// The buildShortExportPlan / planShortsBatch opts for the current dialog
// controls. width/height/fps stay the engine defaults (the Shorts standard).
// Sprint 32B: reframeBias rides (the chips default to 'center'), so plan
// entries carry cropX - advisory geometry for the crop-window preview; the
// export's actual reframe is governed by the fit mode (documented in the
// S32-B export note below).
// Sprint 41 (task-80 item 5): 'auto' is the motion-aware state - reframeBias
// is OMITTED and the analysis hint rides as motionBias, the engine DEFAULT
// (buildShortExportPlan's S41 resolution order: user bias > motion hint >
// no cropX). No hint yet -> neither rides (the frozen no-cropX shape).
function shortsPipelineOpts() {
  const opts = {
    fit: shFitMode || undefined, // undefined = engine default (blur when aspects differ)
    style: shCaptionStyle
  };
  if (shReframeBias === 'auto') {
    if (shMotionHint) opts.motionBias = shMotionHint;
  } else {
    opts.reframeBias = shReframeBias;
  }
  return opts;
}

// The dialog's reframe + caption-style controls (Sprint 24B). The fit chips
// surface the engine's aspect-differs default rationale (shortReframeDefault):
// when the project aspect differs from 9:16 the default is 'blur' (whole frame
// kept over a blurred fill - cover can silently crop a face or a caption);
// when the aspects match there is nothing to reframe and clips keep their
// source fit. Both chips re-render the list so every row's preview chip
// reflects the current choice.
function renderShortsPipelineControls() {
  const fitHost = $('sh-fit-chips');
  const noteEl = $('sh-fit-note');
  if (!fitHost || !noteEl) return;
  const p = state.project;
  const rd = shortReframeDefault(p, SHORT_PIPELINE_DEFAULTS.width, SHORT_PIPELINE_DEFAULTS.height);
  const effective = shFitMode || rd.fit; // 'blur' | 'cover' | null (source fit)
  fitHost.textContent = '';
  const options = [];
  if (!rd.differs) options.push({ id: null, label: t('shorts.fit.source'), isDefault: true });
  options.push({ id: 'blur', label: t('shorts.fit.blur'), isDefault: rd.differs });
  options.push({ id: 'cover', label: t('shorts.fit.cover'), isDefault: false });
  const refreshList = () => { renderShortsPipelineControls(); if (shLastPlan) renderShortsList(shLastPlan); };
  for (const opt of options) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'sh-fit-chip' + (effective === opt.id ? ' active' : '');
    b.textContent = opt.isDefault ? `${opt.label} ${t('shorts.fit.default')}` : opt.label;
    b.setAttribute('aria-pressed', effective === opt.id ? 'true' : 'false');
    b.addEventListener('click', () => { shFitMode = opt.id; refreshList(); });
    fitHost.appendChild(b);
  }
  noteEl.textContent = rd.reason === 'match' ? t('shorts.fit.note.match')
    : rd.reason === 'unknown' ? t('shorts.fit.note.unknown')
    : t('shorts.fit.note.differs', { aspect: aspectLabel(p && p.width, p && p.height) });
  const styleHost = $('sh-style-chips');
  if (!styleHost) return;
  styleHost.textContent = '';
  for (const st of CAPTION_STYLES) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'style-chip' + (shCaptionStyle === st.id ? ' active' : '');
    b.setAttribute('aria-pressed', shCaptionStyle === st.id ? 'true' : 'false');
    const sw = document.createElement('span');
    sw.className = 'style-swatch';
    for (const c of st.swatch) {
      const i = document.createElement('i');
      i.style.background = c;
      sw.appendChild(i);
    }
    const label = document.createElement('span');
    label.textContent = dataLabel('capstyle', st.id, null, st.label);
    b.append(sw, label);
    b.addEventListener('click', () => { shCaptionStyle = st.id; refreshList(); });
    styleHost.appendChild(b);
  }
  // Sprint 32B (task-68): the reframe bias chips (S32-A crop-window bias).
  // Advisory geometry - the note spells out that the export's actual reframe
  // is governed by the fit mode above; the bias rides the plan as cropX and
  // drives each row's crop-window preview. Clicking re-renders the list so
  // every preview canvas slides to the new window position.
  // Sprint 41 (task-80 item 5): a fourth "Auto (motion)" chip joins the row -
  // a GUI state (never an engine id) that makes the deterministic column-
  // energy analysis hint the crop-window DEFAULT; clicking any of the three
  // bias chips overrides it (user choice always wins).
  const biasHost = $('sh-bias-chips');
  const biasNote = $('sh-bias-note');
  if (biasHost) {
    biasHost.textContent = '';
    for (const id of REFRAME_BIAS_IDS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'sh-fit-chip' + (shReframeBias === id ? ' active' : '');
      b.textContent = t(SH_BIAS_LABEL_KEYS[id]);
      b.setAttribute('aria-pressed', shReframeBias === id ? 'true' : 'false');
      b.addEventListener('click', () => { shReframeBias = id; refreshList(); });
      biasHost.appendChild(b);
    }
    const autoB = document.createElement('button');
    autoB.type = 'button';
    autoB.className = 'sh-fit-chip' + (shReframeBias === 'auto' ? ' active' : '');
    autoB.textContent = t('shorts.bias.auto');
    autoB.setAttribute('aria-pressed', shReframeBias === 'auto' ? 'true' : 'false');
    autoB.addEventListener('click', () => { shReframeBias = 'auto'; refreshList(); });
    biasHost.appendChild(autoB);
  }
  if (biasNote) {
    biasNote.textContent = shReframeBias === 'auto' ? t('shorts.motion.note') : t('shorts.bias.note');
  }
  renderShortsMotionRow(biasNote);
}

// Sprint 41 (task-80 item 5): the runtime-built motion analysis row (index.
// html is out of the S41 write scope - the S33-B drift-panel precedent). It
// exists ONLY in the Auto state: the analyze button + the last hint result.
// Rebuilt with the controls (the refreshList pattern), anchored after the
// bias note. The button is disabled while an analysis is in flight.
function renderShortsMotionRow(anchor) {
  if (shMotionRow) { shMotionRow.remove(); shMotionRow = null; }
  if (!anchor || shReframeBias !== 'auto') return;
  const row = document.createElement('div');
  row.className = 'cv-frame-actions'; // the covers modal's flex action-row pattern
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'tbtn mini';
  btn.textContent = t('shorts.motion.analyze');
  btn.disabled = shMotionBusy;
  btn.addEventListener('click', () => { runMotionAnalysis(); });
  row.appendChild(btn);
  if (shMotionHint) {
    const hint = document.createElement('span');
    hint.className = 'sh-crop-cap'; // the crop-caption small-text style
    hint.textContent = t('shorts.motion.done', { bias: t(SH_BIAS_LABEL_KEYS[shMotionHint]) });
    row.appendChild(hint);
  }
  anchor.insertAdjacentElement('afterend', row);
  shMotionRow = row;
}

// Sprint 41 (task-80 item 5): the deterministic column-energy motion
// analysis run. Target: the FIRST planned short's first clip media over the
// short's source span (the analysis is a per-request ffmpeg decode - one
// media, bounded window, MOTION_ANALYSIS_DEFAULTS geometry; the cost/accuracy
// trade-off is documented in highlights.js). The pure engine chain
// (columnEnergyFromGrayFrames -> centroidFromColumnEnergy ->
// motionBiasFromCentroid) lands the hint in shMotionHint; the Auto chip then
// rides it as the crop-window DEFAULT. Failure degrades to a toast - the
// user's bias choice always wins either way.
async function runMotionAnalysis() {
  if (shMotionBusy) return;
  if (!window.api || typeof window.api.motionAnalyze !== 'function') {
    toast(t('shorts.motion.unavailable'), 'warn', 4600);
    return;
  }
  const plan = shLastPlan;
  const first = (plan && Array.isArray(plan.shorts) && plan.shorts.length) ? plan.shorts[0] : null;
  const sub = (first && Array.isArray(first.clips) && first.clips.length) ? first.clips[0] : null;
  const src = sub ? getClip(sub.clipId) : null;
  const media = (src && src.mediaId) ? getMedia(src.mediaId) : null;
  if (!state.project || !sub || !media || typeof media.path !== 'string' || !media.path) {
    toast(t('shorts.motion.needplan'), 'warn', 4600);
    return;
  }
  shMotionBusy = true;
  renderShortsMotionRow($('sh-bias-note')); // rebuild: the button shows the busy state
  setStatus(t('shorts.motion.running'));
  try {
    const speed = Number.isFinite(src.speed) ? src.speed : 1;
    const span = Math.max(0.1, (Number(sub.end) - Number(sub.start)) * speed);
    const res = await window.api.motionAnalyze({
      src: media.path,
      start: Number.isFinite(Number(sub.inPoint)) && Number(sub.inPoint) >= 0 ? Number(sub.inPoint) : 0,
      duration: span,
      width: MOTION_ANALYSIS_DEFAULTS.width,
      height: MOTION_ANALYSIS_DEFAULTS.height,
      frames: MOTION_ANALYSIS_DEFAULTS.frames
    });
    const raw = (res && typeof res.data === 'string' && res.data) ? res.data : '';
    const bytes = raw ? Uint8Array.from(atob(raw), (c) => c.charCodeAt(0)) : null;
    const energy = (bytes && res.frames > 0)
      ? columnEnergyFromGrayFrames(bytes, res.width, res.height, res.frames)
      : null;
    const centroid = energy ? centroidFromColumnEnergy(energy) : null;
    const warnings = [];
    const hint = motionBiasFromCentroid(centroid, warnings);
    for (const w of warnings) console.warn('[motion]', w);
    shMotionHint = hint;
    if (hint) {
      const label = t(SH_BIAS_LABEL_KEYS[hint]);
      toast(t('shorts.motion.done', { bias: label }), 'good', 5200);
      setStatus(t('shorts.motion.done', { bias: label }));
    } else {
      toast(t('shorts.motion.none'), 'info', 5200);
      setStatus(t('shorts.motion.none'));
    }
  } catch (e) {
    toast(t('shorts.motion.fail', { message: String((e && e.message) || e) }), 'bad', 6000);
  } finally {
    shMotionBusy = false;
    if (!$('shorts-modal').classList.contains('hidden')) {
      renderShortsPipelineControls();
      if (shLastPlan) renderShortsList(shLastPlan);
    }
  }
}

// ---------- Sprint 32B (task-68): Shorts Factory v2 GUI helpers ----------
// The "why this score" breakdown panel, the crop-window preview schematic,
// the per-short cover/title controls and the export-time cover sidecar
// generator. Everything DOM/canvas lives here; the pure geometry/naming math
// rides the engines (highlights.js breakdownComponents, shortspipeline.js
// shortCoverSidecarPath/shortCoverFrameTime, reframeCropX).

// Signed one-line number for the breakdown rows: '+15', '-15', '0', '1.5'.
function fmtScoreDelta(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '0';
  const abs = Math.abs(n);
  let s;
  if (Number.isInteger(abs)) s = String(abs);
  else {
    s = abs >= 100 ? abs.toFixed(1) : abs.toFixed(2);
    s = s.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
  }
  return (n > 0 ? '+' : n < 0 ? '-' : '') + s;
}

// The crop-window preview schematic (documented choice per task-68): a
// canvas showing the SOURCE frame's aspect with the 9:16 crop window placed
// at the current bias's reframeCropX position. A schematic (not a decoded
// frame) keeps the per-row render synchronous and free of video decodes -
// the geometry is the point: where the bias slides the window.
function drawCropPreviewSchematic(cv, bias) {
  const ctx = cv && cv.getContext ? cv.getContext('2d') : null;
  if (!ctx) return;
  const p = state.project;
  const pw = Number(p && p.width) > 0 ? Number(p.width) : 1920;
  const ph = Number(p && p.height) > 0 ? Number(p.height) : 1080;
  const W = cv.width;
  const H = cv.height;
  ctx.clearRect(0, 0, W, H);
  // letterbox the source frame into the canvas (project aspect)
  const srcAspect = pw / ph;
  let sw = W;
  let sh = W / srcAspect;
  if (sh > H) { sh = H; sw = H * srcAspect; }
  const ox = (W - sw) / 2;
  const oy = (H - sh) / 2;
  ctx.fillStyle = 'rgba(74, 59, 82, 0.14)'; // source frame
  ctx.fillRect(ox, oy, sw, sh);
  // the 9:16 crop window at the bias's cropX (project px -> canvas px)
  const tw = SHORT_PIPELINE_DEFAULTS.width;
  const th = SHORT_PIPELINE_DEFAULTS.height;
  const cropX = reframeCropX({ sourceW: pw, sourceH: ph, targetW: tw, targetH: th, bias });
  const windowW = Math.min(pw, ph * (tw / th));
  const scale = sw / pw;
  const wx = ox + cropX * scale;
  const ww = windowW * scale;
  ctx.fillStyle = 'rgba(255, 92, 147, 0.20)';
  ctx.fillRect(wx, oy, ww, sh);
  ctx.strokeStyle = '#FF5C93';
  ctx.lineWidth = 2;
  ctx.strokeRect(wx + 1, oy + 1, Math.max(1, ww - 2), Math.max(1, sh - 2));
}

// "Why this score": the expandable breakdown panel for one short. Component
// rows (all six signed ledger fields, base folded in as its own row) with
// proportional bars - positives mint, penalties danger-red - and the TOTAL
// emphasized on its own rule. reasons[] keep their chip display unchanged.
function renderShortBreakdown(s) {
  const wrap = document.createElement('div');
  wrap.className = 'sh-why';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'sh-why-toggle';
  const panel = document.createElement('div');
  panel.className = 'sh-why-panel hidden';
  const setLabel = (open) => {
    btn.textContent = open ? t('shorts.why.hide') : t('shorts.why.show');
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  };
  setLabel(false);
  btn.addEventListener('click', () => {
    const open = !panel.classList.contains('hidden');
    panel.classList.toggle('hidden', open);
    setLabel(!open);
  });
  const comps = breakdownComponents(s.breakdown);
  let maxAbs = 1e-9;
  for (const c of comps) maxAbs = Math.max(maxAbs, Math.abs(c.value));
  for (const c of comps) {
    const row = document.createElement('div');
    row.className = 'sh-why-row';
    const label = document.createElement('span');
    label.className = 'sh-why-label';
    label.textContent = t(SH_BD_LABEL_KEYS[c.key] || c.key);
    const bar = document.createElement('span');
    bar.className = 'sh-why-bar';
    const fill = document.createElement('i');
    fill.className = c.value < 0 ? 'neg' : 'pos';
    fill.style.width = Math.max(2, Math.round((Math.abs(c.value) / maxAbs) * 100)) + '%';
    bar.appendChild(fill);
    const val = document.createElement('span');
    val.className = 'sh-why-val' + (c.value < 0 ? ' neg' : c.value > 0 ? ' pos' : '');
    val.textContent = fmtScoreDelta(c.value);
    row.append(label, bar, val);
    panel.appendChild(row);
  }
  const totalRow = document.createElement('div');
  totalRow.className = 'sh-why-row total';
  const totalLabel = document.createElement('span');
  totalLabel.className = 'sh-why-label';
  totalLabel.textContent = t('shorts.bd.total');
  const totalVal = document.createElement('span');
  totalVal.className = 'sh-why-val';
  const total = Number(s.breakdown && s.breakdown.total);
  totalVal.textContent = Number.isFinite(total) ? fmtScoreDelta(total) : fmtScoreDelta(s.score);
  totalRow.append(totalLabel, totalVal);
  panel.appendChild(totalRow);
  wrap.append(btn, panel);
  return wrap;
}

// The per-short cover picker + on-screen title input. State lives ON the plan
// short itself (s.coverSource / s.titleText) - planShorts owns the plan
// objects for the session (the S32-A contract: "per-short variation is the
// GUI's job"), and planShortsBatch reads them back at export time, so the
// dialog edits and the export see one source of truth. Chip clicks rebuild
// this box in place (the title input is never re-rendered mid-typing).
function renderShortCoverTitle(s) {
  const box = document.createElement('div');
  box.className = 'sh-ct';
  const fill = () => {
    box.textContent = '';
    // --- cover source chips (the model's three types) ---
    const head = document.createElement('div');
    head.className = 'sh-ct-label';
    head.textContent = t('shorts.cover.label');
    box.appendChild(head);
    const chips = document.createElement('div');
    chips.className = 'sh-fit-chips sh-ct-chips';
    const cur = (s.coverSource && typeof s.coverSource === 'object' && !Array.isArray(s.coverSource))
      ? s.coverSource : { type: 'frame' };
    for (const type of COVER_SOURCE_TYPES) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'sh-fit-chip sh-ct-chip' + (cur.type === type ? ' active' : '');
      b.textContent = t(SH_COVER_LABEL_KEYS[type]);
      b.setAttribute('aria-pressed', cur.type === type ? 'true' : 'false');
      b.addEventListener('click', () => {
        // switching type resets the contextual field (a fresh default per type)
        s.coverSource = { type };
        fill();
        const again = box.querySelector('.sh-ct-chip.active');
        if (again) again.focus();
      });
      chips.appendChild(b);
    }
    box.appendChild(chips);
    // --- the contextual field for the chosen type ---
    if (cur.type === 'frame') {
      const fld = document.createElement('label');
      fld.className = 'fld sh-ct-fld';
      const span = document.createElement('span');
      span.textContent = t('shorts.cover.time');
      const input = document.createElement('input');
      input.type = 'number';
      input.min = '0';
      input.step = '0.1';
      if (Number.isFinite(Number(cur.time)) && Number(cur.time) >= 0) input.value = String(cur.time);
      input.placeholder = t('shorts.cover.time.ph');
      input.setAttribute('aria-label', t('shorts.cover.time'));
      input.addEventListener('change', () => {
        const v = Number(input.value);
        if (input.value !== '' && Number.isFinite(v) && v >= 0) s.coverSource.time = v;
        else delete s.coverSource.time; // empty = the short's start (engine default)
      });
      fld.append(span, input);
      box.appendChild(fld);
    } else if (cur.type === 'card') {
      const fld = document.createElement('label');
      fld.className = 'fld sh-ct-fld';
      const span = document.createElement('span');
      span.textContent = t('shorts.cover.style');
      const sel = document.createElement('select');
      for (const st of CARD_STYLES) {
        const o = document.createElement('option');
        o.value = st.id;
        o.textContent = dataLabel('cardstyle', st.id, null, st.label);
        if (cur.style === st.id) o.selected = true;
        sel.appendChild(o);
      }
      if (!CARD_STYLES.some(st => st.id === cur.style)) sel.value = CARD_STYLES[0].id;
      sel.setAttribute('aria-label', t('shorts.cover.style'));
      sel.addEventListener('change', () => { s.coverSource.style = sel.value; });
      fld.append(span, sel);
      box.appendChild(fld);
    } else { // 'plan'
      const fld = document.createElement('label');
      fld.className = 'fld sh-ct-fld';
      const span = document.createElement('span');
      span.textContent = t('shorts.cover.planid');
      const input = document.createElement('input');
      input.type = 'text';
      if (typeof cur.planId === 'string') input.value = cur.planId;
      input.placeholder = t('shorts.cover.planid.ph');
      input.setAttribute('aria-label', t('shorts.cover.planid'));
      input.addEventListener('change', () => {
        const v = input.value.trim();
        if (v) s.coverSource.planId = v;
        else delete s.coverSource.planId;
      });
      fld.append(span, input);
      box.appendChild(fld);
      const note = document.createElement('div');
      note.className = 'sh-ct-note';
      // S41 (task-80 item 3): the registry landed - saved Cover Studio plans
      // resolve at export; the S32-B "cannot resolve yet" note is superseded
      // by the resolved note (the unknown-id fallback is still documented).
      note.textContent = t('shorts.cover.plan.resolved');
      box.appendChild(note);
    }
    // --- on-screen title text (defaults to suggestedTitle) ---
    const titleFld = document.createElement('label');
    titleFld.className = 'fld sh-ct-fld sh-ct-title';
    const titleSpan = document.createElement('span');
    titleSpan.textContent = t('shorts.title.label');
    const titleInput = document.createElement('input');
    titleInput.type = 'text';
    if (typeof s.titleText === 'string') titleInput.value = s.titleText;
    titleInput.placeholder = String(s.suggestedTitle || '');
    titleInput.setAttribute('aria-label', t('shorts.title.aria'));
    // 'input' (not 'change') and NO re-render: the engine falls back to
    // suggestedTitle when the text is blank, so an empty input is a clean
    // "use the default" state.
    titleInput.addEventListener('input', () => { s.titleText = titleInput.value; });
    titleFld.append(titleSpan, titleInput);
    box.appendChild(titleFld);
  };
  fill();
  return box;
}

// Grab one frame from a media file as a PNG data URL, cropped to the 9:16
// cover shape at the given bias. A hidden <video>/<img> element does the
// decode (the /__media/ token URL the preview uses - same-origin, canvas-safe
// like the shipped saveFrame path); the live preview/playhead is NEVER
// touched. Resolves null on any failure (missing file, decode error, 6s
// timeout) - the caller degrades to "no sidecar" with a warning.
function grabMediaFrameDataUrl(media, timeSec, bias) {
  return new Promise((resolve) => {
    try {
      const isImage = media && media.kind === 'image';
      const el = document.createElement(isImage ? 'img' : 'video');
      if (!isImage) { el.muted = true; el.preload = 'auto'; }
      let settled = false;
      const done = (dataUrl) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try { el.removeAttribute('src'); } catch (e) { /* detached already */ }
        resolve(dataUrl);
      };
      const timer = setTimeout(() => done(null), 6000);
      el.addEventListener('error', () => done(null), { once: true });
      const draw = () => {
        try {
          const vw = isImage ? el.naturalWidth : el.videoWidth;
          const vh = isImage ? el.naturalHeight : el.videoHeight;
          if (!vw || !vh) { done(null); return; }
          // the same window geometry reframeCropX computes, at MEDIA
          // resolution (a 4K source in a 1080p project crops proportionally)
          const windowW = Math.min(vw, vh * (SHORT_PIPELINE_DEFAULTS.width / SHORT_PIPELINE_DEFAULTS.height));
          const maxX = Math.max(0, vw - windowW);
          let x = maxX / 2;
          if (bias === 'left') x = 0;
          else if (bias === 'right') x = maxX;
          x = Math.min(Math.max(x, 0), maxX);
          const c = document.createElement('canvas');
          c.width = SHORT_PIPELINE_DEFAULTS.width;
          c.height = SHORT_PIPELINE_DEFAULTS.height;
          const ctx = c.getContext('2d');
          ctx.drawImage(el, x, 0, windowW, vh, 0, 0, c.width, c.height);
          done(c.toDataURL('image/png'));
        } catch (e) { done(null); }
      };
      if (isImage) {
        el.onload = draw;
        el.src = mediaUrl(media);
      } else {
        el.addEventListener('loadedmetadata', () => {
          try {
            const dur = Number(el.duration);
            const target = Number.isFinite(dur) && dur > 0
              ? Math.min(Math.max(0, timeSec), Math.max(0, dur - 0.05))
              : Math.max(0, timeSec);
            el.currentTime = target;
          } catch (e) { draw(); }
        }, { once: true });
        el.addEventListener('seeked', draw, { once: true });
        el.src = mediaUrl(media);
      }
    } catch (e) { resolve(null); }
  });
}

// The export-time cover treatment for ONE batch job -> PNG data URL | null.
// 'card' draws a 1080x1920 title card (cards.js drawCard - the same generator
// the Title Card dialog uses); 'plan' (Sprint 41, task-80 item 3) renders the
// saved Cover Studio plan at the sidecar geometry - exportAllShorts resolves
// the registry FIRST, so a 'plan' reaching here means the record exists (an
// unresolved id never gets this far: the caller warns + falls back to a
// frame); 'frame' grabs the frame at cover.time ?? the short's start
// (shortCoverFrameTime). The sidecar is written next to the exported mp4 by
// exportAllShorts; the exporter itself is untouched.
async function generateShortCoverData(job, cover) {
  const type = (cover && typeof cover === 'object') ? cover.type : 'frame';
  const title = (job && typeof job.title === 'string' && job.title.trim())
    ? job.title.trim()
    : ((job && typeof job.suggestedTitle === 'string') ? job.suggestedTitle : '');
  if (type === 'card') {
    try {
      const styleId = CARD_STYLES.some(st => st.id === cover.style) ? cover.style : CARD_STYLES[0].id;
      return drawCard({
        title: title || 'Short',
        width: SHORT_PIPELINE_DEFAULTS.width,
        height: SHORT_PIPELINE_DEFAULTS.height,
        styleId
      });
    } catch (e) { return null; }
  }
  if (type === 'plan') {
    // S41 (task-80 item 3): the registry-resolved Cover Studio plan painted
    // at the sidecar geometry (1080x1920 - paintCoverPlan letterbox-fits the
    // plan's own size, so a 16:9 plan lands as a centred band, never a crop).
    const record = getCoverPlan(cover.planId);
    if (!record) return null; // unresolved: the caller already warned + fell back
    try {
      const plan = buildCoverPlan({
        template: record.template || undefined,
        size: record.size || undefined,
        palette: record.palette || undefined,
        headline: record.headline,
        subtext: record.subtext,
        number: record.number,
        before: record.before,
        after: record.after,
        caption: record.caption
      });
      const cv = document.createElement('canvas');
      cv.width = SHORT_PIPELINE_DEFAULTS.width;
      cv.height = SHORT_PIPELINE_DEFAULTS.height;
      paintCoverPlan(cv.getContext('2d'), plan, cv.width, cv.height, false);
      return cv.toDataURL('image/png');
    } catch (e) { return null; }
  }
  // frame: the first clip's media at the cover time
  const first = (job && Array.isArray(job.clips)) ? job.clips[0] : null;
  if (!first || typeof first !== 'object') return null;
  const src = getClip(first.clipId);
  const media = src ? getMedia(src.mediaId) : null;
  if (!media) return null;
  const timeRaw = Number(cover && cover.time);
  const time = (Number.isFinite(timeRaw) && timeRaw >= 0) ? timeRaw : shortCoverFrameTime(job);
  return grabMediaFrameDataUrl(media, time, shReframeBias);
}

function renderShortsList(plan) {
  const listEl = $('sh-list');
  if (!listEl) return;
  listEl.textContent = '';
  const fps = state.project ? state.project.fps : 30;
  if (!plan.shorts.length) {
    const row = document.createElement('div');
    row.className = 'sc-times';
    row.textContent = t('shorts.nocands');
    listEl.appendChild(row);
    return;
  }
  for (const s of plan.shorts) {
    const row = document.createElement('div');
    row.className = 'sh-row';
    const head = document.createElement('div');
    head.className = 'sh-head';
    const title = document.createElement('span');
    title.textContent = `⚡ ${s.suggestedTitle}`;
    const meta = document.createElement('span');
    meta.className = 'sh-meta';
    meta.textContent = t('shorts.meta', { dur: fmtDur(s.duration), score: Math.round(s.score) });
    head.append(title, meta);
    const chips = document.createElement('div');
    chips.className = 'sh-chips';
    const timeChip = document.createElement('span');
    timeChip.className = 'sh-chip';
    timeChip.textContent = `${fmtTC(s.start, fps)} → ${fmtTC(s.end, fps)}`;
    chips.appendChild(timeChip);
    const clipChip = document.createElement('span');
    clipChip.className = 'sh-chip';
    const n = Array.isArray(s.clips) ? s.clips.length : 0;
    clipChip.textContent = n === 1 ? t('shorts.clips.one') : t('shorts.clips.many', { n });
    chips.appendChild(clipChip);
    for (const r of (Array.isArray(s.reasons) ? s.reasons : []).slice(0, 4)) {
      const c = document.createElement('span');
      c.className = 'sh-chip reason';
      c.textContent = r;
      chips.appendChild(c);
    }
    // Sprint 24B: per-short repurposing preview - what "Make it a Short"
    // would apply right now (target geometry + reframe fit + caption style),
    // recomputed from the dialog controls on every render. buildShortExportPlan
    // is pure and cheap, so rendering it live costs nothing.
    if (state.project) {
      const ep = buildShortExportPlan(s, state.project, shortsPipelineOpts());
      const planChip = document.createElement('span');
      planChip.className = 'sh-chip plan';
      const bits = [`${ep.exportSpec.width}×${ep.exportSpec.height}`, `${ep.exportSpec.fps}fps`];
      const fitRaw = ep.clips.length ? ep.clips[0].fit : '';
      // literal catalog keys only - the i18n static scanner reads every
      // single-quoted t() argument in this file as a key to verify
      if (fitRaw === 'blur') bits.push(t('shorts.fit.blur'));
      else if (fitRaw === 'cover') bits.push(t('shorts.fit.cover'));
      else if (fitRaw) bits.push(fitRaw);
      const st = captionStyle(ep.captionStyle);
      bits.push(st ? dataLabel('capstyle', st.id, null, st.label) : ep.captionStyle);
      planChip.textContent = bits.join(' · ');
      chips.appendChild(planChip);
    }
    row.append(head, chips);
    // Sprint 32B (task-68): the crop-window preview - the 9:16 window the
    // current reframe bias places on the source frame (schematic canvas;
    // re-rendered with the list, so it slides when the bias chips change).
    // Sprint 41 (task-80 item 5): the 'auto' state previews the EFFECTIVE
    // bias (the motion hint when one exists, else center) - the schematic
    // never sees the GUI-only 'auto' state.
    const previewBias = shReframeBias === 'auto' ? (shMotionHint || 'center') : shReframeBias;
    const cropRow = document.createElement('div');
    cropRow.className = 'sh-crop-row';
    const cropCv = document.createElement('canvas');
    cropCv.className = 'sh-crop-canvas';
    cropCv.width = 264; // 2x the CSS size for crisp strokes
    cropCv.height = 148;
    cropCv.setAttribute('role', 'img');
    cropCv.setAttribute('aria-label', t('shorts.crop.aria', { bias: t(SH_BIAS_LABEL_KEYS[previewBias]) }));
    drawCropPreviewSchematic(cropCv, previewBias);
    const cropCap = document.createElement('span');
    cropCap.className = 'sh-crop-cap';
    cropCap.textContent = t('shorts.crop.cap');
    cropRow.append(cropCv, cropCap);
    row.appendChild(cropRow);
    // Sprint 32B: "why this score" - the expandable breakdown ledger panel
    // (the S32-A breakdown rides every planned short; reasons chips above
    // stay as they were).
    if (s.breakdown && typeof s.breakdown === 'object') {
      row.appendChild(renderShortBreakdown(s));
    }
    // Sprint 32B: per-short cover picker + on-screen title input.
    row.appendChild(renderShortCoverTitle(s));
    // Sprint 24B: the one-click repurposing action for THIS short.
    const actions = document.createElement('div');
    actions.className = 'sh-row-actions';
    const makeBtn = document.createElement('button');
    makeBtn.type = 'button';
    makeBtn.className = 'tbtn mini accent';
    makeBtn.textContent = t('shorts.make');
    makeBtn.setAttribute('aria-label', t('shorts.make.aria', { title: s.suggestedTitle || 'Short' }));
    makeBtn.addEventListener('click', () => makeItAShort(s));
    actions.appendChild(makeBtn);
    row.appendChild(actions);
    listEl.appendChild(row);
  }
}

function runShortsAnalysis() {
  const statusEl = $('sh-status');
  const summaryEl = $('sh-summary');
  const warnEl = $('sh-warnings');
  const goBtn = $('sh-go');
  const exportBtn = $('sh-exportall'); // Sprint 24B: enabled with the plan, like sh-go
  if (!$('sh-list')) return;
  summaryEl.textContent = '';
  warnEl.textContent = '';
  shLastPlan = null;
  goBtn.disabled = true;
  if (exportBtn) exportBtn.disabled = true;
  if (!state.project) { statusEl.textContent = t('shorts.openfirst'); renderShortsList({ shorts: [] }); return; }
  // planShorts is pure and synchronous: inputs are never mutated, no ffmpeg
  const plan = planShorts(state.project, shortsOpts());
  shLastPlan = plan;
  const summary = shortsSummary(plan);
  renderShortsList(plan);
  if (!summary.count) {
    statusEl.textContent = t('shorts.nocands2');
    return;
  }
  statusEl.textContent = summary.count === 1 ? t('shorts.found.one', { dur: fmtDur(summary.totalSec) }) : t('shorts.found.many', { n: summary.count, dur: fmtDur(summary.totalSec) });
  goBtn.disabled = false;
  if (exportBtn) exportBtn.disabled = false;
  const bold = (t) => { const b = document.createElement('b'); b.textContent = t; return b; };
  summaryEl.append(
    bold(summary.count === 1 ? t('shorts.summary.one') : t('shorts.summary.many', { n: summary.count })),
    document.createTextNode(t('shorts.sumtail', { dur: fmtDur(summary.totalSec), score: summary.avgScore.toFixed(1) }))
  );
  for (const w of plan.warnings || []) {
    const line = document.createElement('div');
    line.textContent = t('shorts.warnline', { w });
    warnEl.appendChild(line);
  }
}

// Materialise the plan: one new video track per short, named after its
// suggested title, clips placed contiguously from 0 (first clip at 0, start +=
// duration). Each sub-range copies speed/volume/opacity/muted/fit/transform
// from its source clip so the short looks like the original edit; titles stay
// fresh/off. ONE history step for the whole run (applyMontage pattern):
// pushHistory once, then build tracks/clips directly - addTrack/addClipToTrack
// would each push their own entry.
function createShortTracks() {
  const plan = shLastPlan;
  if (!plan || !plan.shorts.length) { toast(t('shorts.nothing'), 'warn'); return; }
  // Pre-flight: every sub-range needs its media. Missing media skips the
  // sub-range with a warning; a short with no usable clip is dropped so we
  // never create an empty track.
  const warnings = [];
  const prepared = [];
  for (const short of plan.shorts) {
    const items = [];
    for (const sub of Array.isArray(short.clips) ? short.clips : []) {
      const media = getMedia(sub.mediaId);
      if (!media) {
        warnings.push(t('shorts.skipclip', { title: short.suggestedTitle }));
        continue;
      }
      const dur = Number(sub.end) - Number(sub.start);
      if (!(dur > 0)) continue;
      const src = getClip(sub.clipId);
      const speed = src && Number.isFinite(src.speed) && src.speed > 0 ? src.speed : 1;
      // keep the fragment inside the media's remaining source (store invariant)
      let d = dur;
      const maxDur = (Number(media.duration) - Number(sub.inPoint)) / speed;
      if (Number.isFinite(maxDur) && maxDur > 0 && d > maxDur) d = maxDur;
      items.push({ media, sub, src, dur: Math.max(0.1, d), speed });
    }
    if (items.length) prepared.push({ short, items });
  }
  if (!prepared.length) {
    toast(t('shorts.create.nofit'), 'bad', 4200);
    return;
  }
  pushHistory();
  const createdClips = [];
  let insertAt = 1; // addTrack splices video tracks at index 1; keep plan order
  for (const { short, items } of prepared) {
    const track = {
      id: uid(), kind: 'video',
      name: String(short.suggestedTitle || 'Short').slice(0, 120),
      height: 64, muted: false, locked: false, visible: true, clips: []
    };
    state.project.tracks.splice(Math.min(insertAt, state.project.tracks.length), 0, track);
    insertAt++;
    let cursor = 0; // first clip at 0, subsequent clips contiguous
    for (const { media, sub, src, dur, speed } of items) {
      const clip = makeClip(media, cursor, Math.max(0, Number(sub.inPoint) || 0));
      clip.duration = dur; // timeline seconds; the speed-aware source range is clamped above
      clip.speed = speed;
      if (src) {
        clip.volume = Number.isFinite(src.volume) ? src.volume : 1;
        clip.opacity = Number.isFinite(src.opacity) ? src.opacity : 1;
        clip.muted = !!src.muted;
        clip.fit = src.fit || 'contain';
        clip.transform = { ...(src.transform || { x: 0, y: 0, scale: 1, rotation: 0 }) };
      }
      track.clips.push(clip);
      createdClips.push(clip);
      cursor += dur;
    }
    reconcileTrack(track);
  }
  clearSelection();
  for (const c of createdClips) state.selection.add(c.id);
  emit('change'); emit('selection');
  $('shorts-modal').classList.add('hidden'); // structure changed; reopen to re-analyze
  zoomFit();
  refreshPreviewEmpty();
  toast(prepared.length === 1 ? t('shorts.created.one') : t('shorts.created.many', { n: prepared.length }), 'good', 4200);
  setStatus(prepared.length === 1 ? t('shorts.created.status.one', { clips: createdClips.length }) : t('shorts.created.status.many', { n: prepared.length, clips: createdClips.length }));
  for (const w of warnings) toast(w, 'warn', 5200);
}

// ---------- Repurposing Pipeline 2.0 GUI (Sprint 24B, task-53) ----------
// Shared track builder for both materialise paths (the one-click action and
// the batch snapshots): createShortTracks semantics - clips contiguous from 0,
// speed/volume/opacity/muted/transform copied from the source clip - with the
// reframe fit taken from the pipeline plan entry instead of the source clip.
// Returns a DETACHED track (the caller decides whether it lands in the live
// project or rides a queue job's snapshot).
function buildShortTrackFromItems(title, items) {
  const track = {
    id: uid(), kind: 'video',
    name: String(title || 'Short').slice(0, 120),
    height: 64, muted: false, locked: false, visible: true, clips: []
  };
  let cursor = 0; // first clip at 0, subsequent clips contiguous
  for (const it of items) {
    const clip = makeClip(it.media, cursor, it.inPoint);
    clip.duration = it.dur; // timeline seconds; prepareShortItems clamped to the remaining source
    clip.speed = it.speed;
    if (it.src) {
      clip.volume = Number.isFinite(it.src.volume) ? it.src.volume : 1;
      clip.opacity = Number.isFinite(it.src.opacity) ? it.src.opacity : 1;
      clip.muted = !!it.src.muted;
    }
    clip.transform = { ...(it.transform || (it.src && it.src.transform) || { x: 0, y: 0, scale: 1, rotation: 0 }) };
    clip.fit = it.fit; // S24 reframe: blur/cover per the plan (source fit when aspects match)
    track.clips.push(clip);
    cursor += it.dur;
  }
  return track;
}

// Per-short "⚡ Make it a Short": buildShortExportPlan -> preview controls
// (the dialog's fit toggle + caption chips already show what will apply) ->
// materialise. HISTORY STRATEGY (documented per task-53, matching/improving
// createShortTracks): ONE pushHistory for the whole action, then the track is
// built directly (the applyMontage pattern - addTrack/addClipToTrack would
// each push their own entry). The caption-style patch rides the SAME step, so
// a single Ctrl+Z undoes both the track and the style change - an improvement
// over routing through store.applyCaptionStyle, which would push a second
// history entry. The dialog stays open: the plan still describes the original
// clips (the short track is a copy), so the next short can be made right away.
function makeItAShort(short) {
  if (!state.project || !short || typeof short !== 'object') return;
  const ep = buildShortExportPlan(short, state.project, shortsPipelineOpts());
  const { items, warnings } = prepareShortItems(ep, { getClip, getMedia });
  for (const w of ep.warnings) toast(t('shorts.warnline', { w }), 'warn', 5200);
  for (const w of warnings) toast(t('shorts.warnline', { w }), 'warn', 5200);
  if (!items.length) { toast(t('shorts.make.noclips'), 'bad', 4200); return; }
  pushHistory();
  const track = buildShortTrackFromItems(short.suggestedTitle, items);
  state.project.tracks.splice(Math.min(1, state.project.tracks.length), 0, track);
  reconcileTrack(track);
  // caption style rides the selection, inside the SAME history step
  const style = captionStyle(shCaptionStyle);
  if (style) {
    if (!state.project.subtitleStyle || typeof state.project.subtitleStyle !== 'object') {
      state.project.subtitleStyle = {};
    }
    Object.assign(state.project.subtitleStyle, style.patch);
    state.project.subtitleStyle.style = style.id;
  }
  clearSelection();
  for (const c of track.clips) state.selection.add(c.id);
  emit('change'); emit('selection');
  zoomFit();
  refreshPreviewEmpty();
  const styleLabel = style ? style.label : shCaptionStyle;
  toast(t('shorts.make.done', { title: String(short.suggestedTitle || 'Short'), style: styleLabel }), 'good', 4600);
  setStatus(items.length === 1 ? t('shorts.made.status.one', { name: track.name, style: styleLabel }) : t('shorts.made.status.many', { name: track.name, n: items.length, style: styleLabel }));
}

// Shift the project's captions into a short's 0-based window so a batch
// export burns the RIGHT words at the RIGHT times (the snapshot track starts
// at 0 while the cues live on the original timeline). A cue fully outside the
// window drops; word timings shift with their cue and clamp at 0. Pure.
function remapShortCues(cues, start, duration) {
  const out = [];
  const r3 = (x) => Math.round(x * 1000) / 1000;
  for (const cue of Array.isArray(cues) ? cues : []) {
    if (!cue || typeof cue !== 'object') continue;
    const s = Number(cue.start);
    const e = Number(cue.end);
    if (!Number.isFinite(s) || !Number.isFinite(e)) continue;
    const ns = Math.max(0, r3(s - start));
    const ne = Math.min(duration, r3(e - start));
    if (!(ne > ns)) continue;
    const nc = { ...cue, start: ns, end: ne };
    if (Array.isArray(cue.words)) {
      const words = [];
      for (const w of cue.words) {
        if (!w || typeof w !== 'object') continue;
        const ws = Number(w.start);
        const we = Number(w.end);
        if (!Number.isFinite(ws) || !Number.isFinite(we)) continue;
        const nws = Math.max(0, r3(ws - start));
        const nwe = r3(we - start);
        if (!(nwe > 0)) continue;
        words.push({ ...w, start: nws, end: nwe });
      }
      if (words.length) nc.words = words;
      else delete nc.words;
    }
    out.push(nc);
  }
  return out;
}

// PER-JOB PROJECT SNAPSHOT - the batch export mechanism (documented per
// task-53). The S8 queue renders each job against state.project at render
// time, so a per-short export needs its own view of the project: this builds
// one WITHOUT touching the live timeline - just this short's materialised
// track at the target geometry, the chosen caption style patched in, and the
// project's cues remapped into the short's window. The snapshot rides the
// queue's optional job.project opts pass (exporter.js); a job without one
// renders the live project exactly as before. Media is shallow-copied so a
// mid-render library change cannot corrupt an in-flight snapshot.
//
// Sprint 32B (task-68) extends it MINIMALLY with the on-screen title
// treatment: the job's title (short.titleText || suggestedTitle) switches
// the FIRST clip's frozen per-clip title model on - the exporter's existing
// collectTexts -> titleFilter drawtext path burns it into the video, so NO
// exporter change is needed. Geometry is derived from the snapshot's own
// target size (centered, upper third, sized off the height). The cover
// treatment is NOT part of the snapshot: a cover is a separate artifact
// (platforms take thumbnails as separate uploads), so exportAllShorts
// writes a ".cover.png" sidecar next to each exported video instead -
// documented limitation, see the S32-B note at exportAllShorts.
function shortJobSnapshot(job) {
  const p = state.project;
  if (!p) return null;
  const es = (job && typeof job === 'object' && job.exportSpec) ? job.exportSpec : {};
  const { items, warnings } = prepareShortItems(job, { getClip, getMedia });
  for (const w of warnings) console.warn('[shorts]', w);
  if (!items.length) return null; // nothing renderable - the caller skips the job
  const track = buildShortTrackFromItems(job.suggestedTitle || job.targetName, items);
  reconcileTrack(track);
  // S32-B: on-screen title -> the first clip's title model (drawtext path).
  const snapTitle = (job && typeof job.title === 'string') ? job.title.trim() : '';
  if (snapTitle && track.clips.length) {
    const W = es.width || p.width || 1920;
    const H = es.height || p.height || 1080;
    const first = track.clips[0];
    first.title = {
      ...(first.title || {}),
      on: true, text: snapTitle,
      x: Math.round(W / 2), y: Math.round(H * 0.18),
      size: Math.max(40, Math.round(H * 0.04)),
      color: '#ffffff', animation: 'fade',
      bg: true, bgColor: '#FF8FC7', bgOpacity: 0.7,
      uppercase: false, font: 'rounded'
    };
  }
  const total = items.reduce((acc, it) => acc + it.dur, 0);
  const style = captionStyle(job.captionStyle);
  const subtitleStyle = { ...(p.subtitleStyle || {}) };
  if (style) { Object.assign(subtitleStyle, style.patch); subtitleStyle.style = style.id; }
  return {
    ...p,
    width: es.width || p.width,
    height: es.height || p.height,
    fps: es.fps || p.fps,
    tracks: [track],
    subtitleStyle,
    subtitles: remapShortCues(p.subtitles, Number(job.start) || 0, total),
    media: Array.isArray(p.media) ? p.media.slice() : []
  };
}

// "📦 Export all shorts": planShortsBatch over the current plan -> one queue
// job per short (exportSpec geometry + the reframe ops applied via the
// per-job snapshot) -> the S8 queue, so per-job progress rides the existing
// queue panel and the timeline stays untouched. Output naming follows the
// house batch convention: the picked file's directory + "<base>.<target>.mp4"
// (shortsBatchPaths dedupes slug collisions). Quality is 'high' (CRF 18 -
// social uploads re-encode), loudnorm/ducking ride the project mix, and the
// encoder rides the export dialog's selection (Auto = best available).
//
// Sprint 32B (task-68) cover/title treatment (DOCUMENTED LIMITATION - loud):
//   - TITLE: baked into the video. The job's title rides shortJobSnapshot
//     onto the snapshot's first clip (the exporter's frozen per-clip title
//     drawtext path renders it - no exporter change).
//   - COVER: NOT burned into the video. The exporter has no cover concept
//     and touching it is out of scope, so each queued job also gets a
//     ".cover.png" SIDECAR next to its mp4 (shortCoverSidecarPath): a
//     1080x1920 drawCard for cover type 'card', the saved Cover Studio plan
//     painted at the sidecar geometry for 'plan' (Sprint 41, task-80 item 3:
//     the registry lookup - project.coverPlans - landed the S41 gap; an
//     UNRESOLVED plan id still falls back to a frame cover with the S32-B
//     warning), or a frame grabbed at cover.time ?? the short's start
//     (cropped to the 9:16 window at the current bias) for 'frame'. Sidecar
//     generation degrades to a warning toast per short on failure (missing
//     media / decode error / 6s timeout); the video export itself always
//     proceeds.
async function exportAllShorts() {
  const plan = shLastPlan;
  if (!state.project) return;
  if (!plan || !plan.shorts.length) { toast(t('shorts.exportall.noplan'), 'warn'); return; }
  const batch = planShortsBatch(plan, { project: state.project, order: 'score', ...shortsPipelineOpts() });
  for (const w of batch.warnings) toast(t('shorts.warnline', { w }), 'warn', 5200);
  if (!batch.jobs.length) { toast(t('shorts.exportall.nojobs'), 'warn'); return; }
  const picked = await window.api.exportDialog('shorts.mp4');
  if (!picked) return; // the user cancelled the output picker - nothing queued
  const slash = Math.max(picked.lastIndexOf('\\'), picked.lastIndexOf('/'));
  const sep = picked.indexOf('\\') >= 0 ? '\\' : '/';
  const dir = slash >= 0 ? picked.slice(0, slash) : '';
  const dot = picked.lastIndexOf('.');
  const baseRaw = (dot > slash ? picked.slice(slash + 1, dot) : picked.slice(slash + 1)) || 'shorts';
  const paths = shortsBatchPaths(batch.jobs, { dir, base: baseRaw, ext: 'mp4', sep });
  const loudnorm = !!(state.project.mix && state.project.mix.loudnorm);
  const ducking = !!(state.project.mix && state.project.mix.ducking);
  const enc = selectedEncoderForExport(); // dialog state; null for audio formats -> x264 default
  await loadMediaToken(); // S32-B: cover sidecars fetch /__media/ URLs (idempotent)
  const specs = [];
  let coversWritten = 0;
  for (let i = 0; i < batch.jobs.length; i++) {
    const job = batch.jobs[i];
    const snapshot = shortJobSnapshot(job);
    if (!snapshot) {
      toast(t('shorts.exportall.skipped', { title: job.suggestedTitle || job.targetName }), 'warn', 5200);
      continue;
    }
    const spec = shortJobToQueueSpec(job, {
      path: paths[i], format: 'mp4', quality: 'high', loudnorm, ducking,
      encoder: enc ? enc.name : undefined,
      encoderPreset: enc && enc.preset ? enc.preset : undefined
    });
    if (spec) {
      // S32-B: the queue label shows the ACTUAL on-screen title when the
      // user overrode it (the spec's frozen label slugs suggestedTitle).
      if (typeof job.title === 'string' && job.title.trim()) {
        spec.label = job.title.trim().slice(0, 120);
      }
      spec.project = snapshot;
      specs.push(spec);
      // S32-B: the cover sidecar PNG (see the S32-B note above). Sequential
      // on purpose: each grab decodes one media file, and the batch is small.
      const jobTitle = job.suggestedTitle || job.targetName || 'Short';
      let cover = (job.cover && typeof job.cover === 'object') ? job.cover : { type: 'frame' };
      // S41 (task-80 item 3): the 'plan' cover source resolves against
      // project.coverPlans now - the S32-B fallback warning fires only when
      // the registry has no such plan (an unknown/blank id still degrades to
      // a frame cover, announced).
      if (cover.type === 'plan' && !getCoverPlan(cover.planId)) {
        toast(t('shorts.cover.planfallback', { title: jobTitle }), 'warn', 5200);
        cover = { type: 'frame' };
      }
      try {
        const coverData = await generateShortCoverData(job, cover);
        const coverPath = coverData ? shortCoverSidecarPath(paths[i]) : null;
        if (coverData && coverPath) {
          await window.api.writeFrame(coverPath, coverData);
          coversWritten++;
        } else {
          // no data (missing media / decode error / timeout) or no path:
          // the video export still proceeds - the sidecar is additive
          toast(t('shorts.cover.fail', { title: jobTitle }), 'warn', 5200);
        }
      } catch (e) {
        toast(t('shorts.cover.fail', { title: jobTitle }), 'warn', 5200);
      }
    }
  }
  if (!specs.length) { toast(t('shorts.exportall.nojobs'), 'bad', 4200); return; }
  enqueueQueueJobs(specs); // Sprint 53B (task-96): the v2 funnel
  toast(coversWritten > 0
    ? t('shorts.exportall.queued.covers', { n: specs.length })
    : t('shorts.exportall.queued', { n: specs.length }), 'info', 3600);
  setStatus(specs.length === 1 ? t('shorts.queued.status.one') : t('shorts.queued.status.many', { n: specs.length }));
}

// ---------- Sprint 31B (task-69): PUBLISH PACK GUI ----------
// The GUI half of the S31-A publish pack engine (publishpack.js): the "📦
// Publish pack" toolbar button (export-adjacent - it is the batch twin of
// ⬆ Export) opens a dialog that plans the whole weekly bundle from ONE
// project and queues it in a single click.
//
// DIALOG (index.html #publishpack-modal; chips/checkboxes/preview are
// JS-built on the renderExportTargets/renderSubtitleProfiles pattern):
//   - preset chips: the engine DEFAULT_PACKS (weeklyBundle / socialPack) +
//     the custom presets persisted in ui-prefs (publishPacks key, house
//     readUiPrefs/writeUiPrefs pattern). Manual checkbox toggles re-sync the
//     active chip: the selection re-matches a preset whenever it equals one,
//     else the dialog shows the "custom" note.
//   - target checkboxes grouped by packTargetGroups() (masters / verticals /
//     subs), labels through dataLabel('pack', ...) like every other registry.
//   - naming prefix input: defaults to packDefaultPrefix(project) (the
//     slugified project name - the engine's own sanitize rules).
//   - subtitle profile select: the S30-B SUBTITLE_PROFILES registry, default
//     = the project's effective profile (profileById, legacy absent ->
//     genericSrt); feeds opts.subtitleProfile into the plan.
//   - job list preview: publishPackPlan re-runs LIVE on every change - order
//     badge + file name + spec line per job - plus the engine warnings and
//     the resolved output folder.
//
// QUEUE MAPPING (the S31-A composition contract, made callable by the pure
// helpers appended to publishpack.js in this sprint):
//   - VIDEO jobs -> enqueueExports with packVideoQueueSettings: spec.width/
//     height -> settings.width/height, spec.quality ('high' = CRF 18) ->
//     settings.quality, spec.fit -> settings.fitOverride, fps supplied at
//     queue time via fpsForExport() (mirroring S24), loudnorm/ducking ride
//     the project mix, the encoder rides the export dialog's selection
//     (Auto = best available) - exactly like exportAllShorts.
//   - OUTPUT DIR: the export dialog's picked file dir when one is present
//     (startExport reads $('exp-output').dataset.path); otherwise the S24
//     export-all pattern - window.api.exportDialog('pack.mp4') and take its
//     directory. Paths are dir + job.name + '.mp4' (packBatchPaths; the
//     engine already made the names collision-safe).
//   - subsBurned -> a burn-in RENDER on the same queue: the engine spec
//     carries no geometry, so the job renders the project's OWN frame (the
//     dialog says so) with a snapshot that forces subtitleStyle.on - the
//     exporter's existing drawtext/ASS burn-in path bakes the subs in, so
//     NO exporter change is needed (buildAssSubtitleFile fires for marked/
//     word-timed cues inside collectTexts; plain cues ride drawtext).
//   - subsSrt / subsVtt -> immediate text downloads on the house path
//     (util.js download(), the same route as the Captions tab ⬇ Export):
//     both ride the profiled generators with the plan's resolved profile
//     (S41, task-80 item 4: cuesToSrtProfiled + cuesToVttProfiled). These
//     are instant file writes, not queue jobs, so they carry no queue
//     progress; the VIDEO jobs' per-job progress rides the queue panel.
let ppPresets = [];      // custom presets loaded from ui-prefs [{name, targets}]
let ppSelected = null;   // Set of target ids for the open dialog
let ppPresetId = 'weeklyBundle'; // active chip id (pack id | 'custom-N' | 'custom')
let ppLastPlan = null;   // last computed {jobs, warnings} (dev hook)
let ppQueueing = false;  // re-entrance guard for the async queue action

// Registry-canonical order for the current selection (deterministic persist).
function ppSelectedTargets() {
  return PACK_TARGET_IDS.filter(id => ppSelected.has(id));
}

// The opts object the dialog feeds publishPackPlan right now.
function ppCurrentOpts() {
  return {
    targets: ppSelectedTargets(),
    naming: { prefix: $('pp-prefix').value },
    subtitleProfile: $('pp-profile').value
  };
}

// The output folder the export dialog picked (startExport's route:
// $('exp-output').dataset.path), '' when none was picked.
function ppPickedDir() {
  const el = $('exp-output');
  const picked = (el && typeof el.dataset.path === 'string') ? el.dataset.path : '';
  if (!picked.trim()) return '';
  const slash = Math.max(picked.lastIndexOf('\\'), picked.lastIndexOf('/'));
  return slash >= 0 ? picked.slice(0, slash) : '';
}

function ppOutputHint() {
  const dir = ppPickedDir();
  return dir ? t('publishpack.output.dir', { dir }) : t('publishpack.output.ask');
}

// The spec line under each preview job name: geometry + quality + fit for
// video jobs (the quality/fit labels ride the EXISTING export dialog keys -
// explicit maps keep every t() call a literal), file/profile for subs jobs.
const PP_QUALITY_KEY = { high: 'export.quality.high', medium: 'export.quality.medium', low: 'export.quality.low' };
const PP_FIT_KEY = { blur: 'inspector.fit.blur', cover: 'inspector.fit.cover', contain: 'inspector.fit.contain' };
function ppSpecLine(job) {
  const target = PACK_TARGETS[job.targetId];
  if (!target) return '';
  const spec = job.spec || {};
  if (target.kind === 'video') {
    const parts = [`${spec.width}×${spec.height}`];
    parts.push(t(PP_QUALITY_KEY[spec.quality] || 'export.quality.medium'));
    if (spec.fit) parts.push(t(PP_FIT_KEY[spec.fit] || 'inspector.fit.blur'));
    return parts.join(' · ');
  }
  const prof = spec.profile ? SUBTITLE_PROFILES[spec.profile] : null;
  const profName = prof ? dataLabel('subprofile', spec.profile, 'name', prof.name) : '';
  if (spec.burnIn) {
    return profName ? t('publishpack.format.burnin') + ' · ' + profName : t('publishpack.format.burnin');
  }
  const fmtKey = spec.format === 'vtt' ? 'publishpack.format.vtt' : 'publishpack.format.srt';
  return profName ? t(fmtKey) + ' · ' + profName : t(fmtKey);
}

// Which preset chip the CURRENT selection matches (engine packs first, then
// custom presets, set equality); 'custom' when nothing matches.
function ppMatchPresetId() {
  const sel = new Set(ppSelectedTargets());
  const equals = (ids) => ids.length === sel.size && ids.every(id => sel.has(id));
  for (const pid of PACK_IDS) if (equals(DEFAULT_PACKS[pid].targets)) return pid;
  for (let i = 0; i < ppPresets.length; i++) if (equals(ppPresets[i].targets)) return 'custom-' + i;
  return 'custom';
}

function renderPublishPackPresets() {
  const host = $('pp-preset-chips');
  if (!host) return;
  host.innerHTML = '';
  const addChip = (id, label, onPick) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'style-chip' + (ppPresetId === id ? ' active' : '');
    b.setAttribute('aria-pressed', String(ppPresetId === id));
    b.textContent = label;
    b.addEventListener('click', onPick);
    host.appendChild(b);
  };
  for (const pid of PACK_IDS) {
    const pack = DEFAULT_PACKS[pid];
    addChip(pid, dataLabel('pack', pid, 'name', pack.name), () => {
      ppSelected = new Set(pack.targets);
      renderPublishPackTargets();
      ppRecompute();
    });
  }
  ppPresets.forEach((preset, i) => {
    addChip('custom-' + i, preset.name || t('publishpack.preset.custom'), () => {
      ppSelected = new Set(preset.targets);
      renderPublishPackTargets();
      ppRecompute();
    });
  });
  // The note under the chips: the preset's own notes for engine packs, the
  // custom note for an unmatched/manual selection.
  const note = $('pp-preset-note');
  if (note) {
    if (DEFAULT_PACKS[ppPresetId]) {
      const pack = DEFAULT_PACKS[ppPresetId];
      note.textContent = dataLabel('pack', ppPresetId, 'notes', pack.notes);
    } else {
      note.textContent = t('publishpack.preset.customnotes');
    }
  }
}

const PP_GROUP_KEY = {
  masters: 'publishpack.targets.masters',
  verticals: 'publishpack.targets.verticals',
  subs: 'publishpack.targets.subs'
};
function renderPublishPackTargets() {
  const host = $('pp-targets');
  if (!host) return;
  host.innerHTML = '';
  const groups = packTargetGroups();
  for (const gid of Object.keys(groups)) {
    const ids = groups[gid];
    if (!ids.length) continue;
    const wrap = document.createElement('div');
    wrap.className = 'pp-group';
    const head = document.createElement('div');
    head.className = 'pp-group-head';
    head.textContent = t(PP_GROUP_KEY[gid] || 'publishpack.targets.label');
    wrap.appendChild(head);
    for (const id of ids) {
      const target = PACK_TARGETS[id];
      const lab = document.createElement('label');
      lab.className = 'chk pp-target-row';
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = ppSelected.has(id);
      box.addEventListener('change', () => {
        if (box.checked) ppSelected.add(id); else ppSelected.delete(id);
        ppRecompute();
      });
      const span = document.createElement('span');
      span.textContent = dataLabel('pack', id, 'name', target.name);
      lab.append(box, span);
      wrap.appendChild(lab);
    }
    host.appendChild(wrap);
  }
}

function renderPublishPackProfiles() {
  const sel = $('pp-profile');
  if (!sel) return;
  sel.innerHTML = '';
  for (const id of SUBTITLE_PROFILE_IDS) {
    const p = SUBTITLE_PROFILES[id];
    const o = document.createElement('option');
    o.value = id;
    o.textContent = dataLabel('subprofile', id, 'name', p.name);
    sel.appendChild(o);
  }
  // Default = the project's EFFECTIVE profile (profileById: a legacy absent
  // state resolves to genericSrt, the same rule the Captions-tab picker uses).
  sel.value = profileById(state.project.subtitleProfile).id;
}

// The LIVE preview: recompute the plan from the current controls, render one
// row per job (order + name + spec), the engine warnings and the output
// folder hint, re-sync the preset chips, and arm the Queue button.
function ppRecompute() {
  const plan = publishPackPlan(state.project, ppCurrentOpts());
  ppLastPlan = plan;
  const host = $('pp-preview');
  if (host) {
    host.innerHTML = '';
    if (!plan.jobs.length) {
      const empty = document.createElement('div');
      empty.className = 'pp-preview-empty';
      empty.textContent = t('publishpack.preview.empty');
      host.appendChild(empty);
    }
    for (const job of plan.jobs) {
      const row = document.createElement('div');
      row.className = 'pp-preview-row';
      row.setAttribute('role', 'listitem');
      const badge = document.createElement('span');
      badge.className = 'pp-preview-order';
      badge.textContent = String(job.order + 1); // human 1-based order
      const name = document.createElement('span');
      name.className = 'pp-preview-name';
      name.textContent = job.name;
      const spec = document.createElement('span');
      spec.className = 'pp-preview-spec';
      spec.textContent = ppSpecLine(job);
      row.append(badge, name, spec);
      host.appendChild(row);
    }
  }
  const warnEl = $('pp-warnings');
  if (warnEl) {
    warnEl.textContent = plan.warnings.length
      ? t('publishpack.warnings', { list: plan.warnings.join(' · ') })
      : '';
  }
  const outEl = $('pp-output');
  if (outEl) outEl.textContent = ppOutputHint();
  const qBtn = $('pp-queue');
  if (qBtn) qBtn.disabled = !plan.jobs.length;
  // Manual toggles may have matched or left a preset: re-derive the chip.
  ppPresetId = ppMatchPresetId();
  renderPublishPackPresets();
}

async function openPublishPack() {
  if (!state.project) return;
  // Same timeline guard as the export dialog: the video jobs need something
  // to render (subs-only packs are still reachable - the queue validates).
  if (timelineDuration() <= 0) { toast(t('export.empty'), 'warn'); return; }
  // Persisted custom presets (ui-prefs pattern, like the smart albums): the
  // pure engine normalizer drops junk entries; the drop count is loud.
  let dropped = 0;
  try {
    const prefs = await readUiPrefs();
    const raw = Array.isArray(prefs.publishPacks) ? prefs.publishPacks : [];
    const normalized = raw.map(packCustomPresetNormalize);
    dropped = normalized.filter(x => !x).length;
    ppPresets = normalized.filter(Boolean);
  } catch (e) { ppPresets = []; }
  if (dropped) toast(t('publishpack.preset.junkskip', { n: dropped }), 'warn', 5200);
  // Fresh session defaults: the weekly bundle preset + the slugified name.
  ppSelected = new Set(DEFAULT_PACKS.weeklyBundle.targets);
  ppPresetId = 'weeklyBundle';
  $('pp-prefix').value = packDefaultPrefix(state.project);
  $('pp-preset-name').value = '';
  renderPublishPackProfiles();
  renderPublishPackTargets();
  ppRecompute(); // chips + notes render through here too
  $('publishpack-modal').classList.remove('hidden');
}

function closePublishPack() {
  const m = $('publishpack-modal');
  if (m) m.classList.add('hidden');
}

// Save the current target selection as a custom preset (ui-prefs publishPacks:
// same-name entries replace, the list caps at 8, junk can never persist -
// packSanitizeTargetList filters on save AND on load).
async function savePublishPackPreset() {
  const name = $('pp-preset-name').value.trim();
  if (!name) { toast(t('publishpack.preset.nameneeded'), 'warn'); return; }
  const targets = ppSelectedTargets();
  if (!targets.length) { toast(t('publishpack.empty'), 'warn'); return; }
  const preset = { name: name.slice(0, 40), targets };
  const next = ppPresets.filter(p => p.name.toLowerCase() !== name.toLowerCase());
  next.push(preset);
  while (next.length > 8) next.shift();
  ppPresets = next;
  try { await writeUiPrefs({ publishPacks: next }); } catch (e) { /* prefs must never break the app */ }
  $('pp-preset-name').value = '';
  ppRecompute();
  toast(t('publishpack.preset.saved', { name: preset.name }), 'good');
}

// The burn-in render's project snapshot: the live project with the caption
// toggle FORCED on - the exporter's existing burn-in path (drawtext for plain
// cues, buildAssSubtitleFile for marked/word-timed cues inside collectTexts)
// then bakes the subs in, so NO exporter change is needed. Media is
// shallow-copied like every other snapshot so a mid-render library change
// cannot corrupt an in-flight job; tracks stay shared (the exporter never
// mutates the snapshot - the 24B contract). Returns null only for a junk
// project; the caller checks the cue list itself.
function ppBurnInSnapshot() {
  const p = state.project;
  if (!p) return null;
  return {
    ...p,
    subtitleStyle: { ...(p.subtitleStyle || {}), on: true },
    media: Array.isArray(p.media) ? p.media.slice() : []
  };
}

// "📦 Queue pack": plan -> split into video / burn-in / subs-file jobs ->
// video + burn-in join the S8 queue (per-job progress rides the queue panel),
// subsSrt/subsVtt download immediately on the house text path.
async function queuePublishPack() {
  if (ppQueueing || !state.project) return;
  ppQueueing = true;
  try {
    const plan = publishPackPlan(state.project, ppCurrentOpts());
    ppLastPlan = plan;
    for (const w of plan.warnings) toast(t('publishpack.warnline', { w }), 'warn', 5200);
    if (!plan.jobs.length) { toast(t('publishpack.empty'), 'warn'); return; }

    // Output dir: the export dialog's picked file dir when present (the
    // startExport route); otherwise the S24 export-all pattern - ask for a
    // file and take its directory. Cancel = nothing queued.
    let dir = ppPickedDir();
    if (!dir) {
      const picked = await window.api.exportDialog('pack.mp4');
      if (!picked) { toast(t('publishpack.nooutput'), 'warn'); return; }
      const slash = Math.max(picked.lastIndexOf('\\'), picked.lastIndexOf('/'));
      dir = slash >= 0 ? picked.slice(0, slash) : '';
    }

    const cues = (state.project.subtitles || [])
      .filter(c => c && typeof c.text === 'string' && c.text.trim());
    const fps = fpsForExport(); // queue-time supply, mirroring S24
    const loudnorm = !!(state.project.mix && state.project.mix.loudnorm);
    const ducking = !!(state.project.mix && state.project.mix.ducking);
    const enc = selectedEncoderForExport(); // dialog state; Auto = best H.264
    const encOpts = {
      fps, loudnorm, ducking, format: 'mp4',
      encoder: enc ? enc.name : undefined,
      encoderPreset: enc && enc.preset ? enc.preset : undefined
    };
    const videoJobs = plan.jobs.filter(j => PACK_TARGETS[j.targetId] && PACK_TARGETS[j.targetId].kind === 'video');
    const subsJobs = plan.jobs.filter(j => PACK_TARGETS[j.targetId] && PACK_TARGETS[j.targetId].kind === 'subs');
    const burnJobs = subsJobs.filter(j => j.spec && j.spec.burnIn === true);
    const fileJobs = subsJobs.filter(j => !(j.spec && j.spec.burnIn === true));

    const specs = [];
    let noCueSkips = 0;

    // Video jobs -> plain queue specs (the live project renders at render
    // time, exactly like startExport's batch targets).
    const vPaths = packBatchPaths(videoJobs, { dir, ext: 'mp4' });
    videoJobs.forEach((j, i) => {
      const settings = packVideoQueueSettings(j, encOpts);
      if (settings) specs.push({ label: j.name, path: vPaths[i], settings });
    });

    // Burned-in subs -> a queue RENDER of the project's own frame with the
    // subs forced on (the engine's subsBurned spec carries no geometry -
    // documented in the dialog + README). One snapshot serves all burn jobs.
    const burnSnapshot = cues.length ? ppBurnInSnapshot() : null;
    if (!burnSnapshot) noCueSkips += burnJobs.length;
    const bPaths = packBatchPaths(burnJobs, { dir, ext: 'mp4' });
    burnJobs.forEach((j, i) => {
      const settings = packBurnInQueueSettings(j, encOpts);
      if (settings && burnSnapshot) specs.push({ label: j.name, path: bPaths[i], settings, project: burnSnapshot });
    });

    // Subs FILE deliverables: immediate downloads on the house text path
    // (util.js download(), the Captions tab ⬇ Export route). Both formats ride
    // the profiled generators with the plan's resolved profile (S41, task-80
    // item 4: VTT joined the profiled path - cuesToVttProfiled).
    let downloaded = 0;
    for (const j of fileJobs) {
      if (!cues.length) { noCueSkips++; continue; }
      const warnings = [];
      const profileId = (j.spec && j.spec.profile) || state.project.subtitleProfile || null;
      const isVtt = !!(j.spec && j.spec.format === 'vtt');
      const text = isVtt
        ? cuesToVttProfiled(cues, profileId, warnings)
        : cuesToSrtProfiled(cues, profileId, warnings);
      for (const w of warnings) toast(t('publishpack.warnline', { w }), 'warn', 5200);
      download(j.name + '.' + (isVtt ? 'vtt' : 'srt'), text);
      downloaded++;
    }

    if (!specs.length && !downloaded) {
      toast(noCueSkips ? t('publishpack.nocues') : t('publishpack.empty'), 'warn', 4200);
      return;
    }
    if (specs.length) {
      enqueueQueueJobs(specs); // Sprint 53B (task-96): the v2 funnel
    }
    closePublishPack();
    const parts = [];
    if (specs.length) {
      parts.push(specs.length === 1 ? t('publishpack.queued.one') : t('publishpack.queued.many', { n: specs.length }));
    }
    if (downloaded) parts.push(t('publishpack.downloaded', { n: downloaded }));
    if (noCueSkips) parts.push(t('publishpack.nocues'));
    toast(parts.join(' · '), 'info', 4200);
    setStatus(t('publishpack.status'));
  } finally {
    ppQueueing = false;
  }
}

function wirePublishPack() {
  $('btn-publishpack').addEventListener('click', openPublishPack);
  $('pp-close').addEventListener('click', closePublishPack);
  $('pp-cancel').addEventListener('click', closePublishPack);
  $('pp-queue').addEventListener('click', queuePublishPack);
  $('pp-prefix').addEventListener('input', ppRecompute);
  $('pp-profile').addEventListener('change', ppRecompute);
  $('pp-savepreset').addEventListener('click', savePublishPackPreset);
  $('pp-preset-name').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); savePublishPackPreset(); }
  });
}

// ---------- Sprint 37B (task-76): FIND MOMENT GUI ----------
// The GUI half of the S37-A Spoken-Word Footage Search engine
// (footageSearch.js, commit 9f15904 - research signal N22: "searching footage
// by spoken words is the fastest way to find any spoken moment in your raw
// footage"; Resolve IntelliSearch / Reelback / ClipCatalog). The "🔍 Find
// moment" toolbar button (spoken-word family - it sits next to 📝 Transcript,
// both surfaces live on the caption cues) opens a dialog that indexes every
// captioned clip LIVE and ranks cue-level hits for a text query.
//
// DIALOG (index.html #find-modal; result rows are JS-built on the
// pp-preview / media-bin row pattern, the two-pane grid mirrors the S31-B
// publish-pack dialog):
//   - left pane: the query input (live ~250ms debounce, [data-autofocus] so
//     the S19-B focus manager lands on it on open), the whole-word toggle,
//     the hit count, the ranked hit list (media thumb + name, mm:ss.s
//     timecode, the engine's *marked* context snippet, "＋ Add at playhead"
//     per hit) and the engine warnings.
//   - right pane: the transcript index status (per-media timed/estimated/
//     none badges), the unindexed-media guidance list (names + the S34 🎙
//     ASR-audio hand-off hint, reused from the subs.asr.next key family) and
//     the B-roll suggestion strip (suggestBrollFromQuery: kind badge + name +
//     coverage + "＋ Add at playhead", limit 6).
//
// INNERHTML SAFETY: the engine's context snippet is PLAIN display text with
// *asterisk* term markers. fmMarkContext() escapes every character first
// (& < > "), then wraps the marker pairs in <mark> - the hit rows are this
// section's ONLY innerHTML site and the only markup they can ever produce is
// <mark>. Everything else rides textContent.
//
// JUMP-TO-MOMENT: setPlayhead(hit.time) - the same store seek the 💬 Review
// jump button uses - plus two cheap extras: selectClip(hit.clipId) when the
// hit resolves to a clip (the 'selection' event repaints the timeline with
// the clip highlighted = the brief "flash"), and the timeline scroll
// container is nudged so the moment is on screen (window.__ncTL.timeToX /
// scrollEl - timeline.js's existing export hook, read-only). The media-bin
// row for the hit's media scrolls into view with a brief .fm-flash ring.
//
// ADD-AT-PLAYHEAD: addMediaAtPlayhead(media) - the media-bin double-click
// path (firstTrackFor -> addClipToTrack at state.playhead; ONE undo step per
// clip, exactly like the bin). Used by BOTH the hit rows and the B-roll
// strip; the bin is the documented precedent for "add clip at playhead".
//
// samplesByMedia DECISION (documented per the task brief): WIRED, lazily.
// buildSearchIndex accepts a PCM provider (mediaId -> {samples, sampleRate},
// FULL-FILE) for envelope-accurate estimated words. The GUI reuses the S33-B
// getWordAudio path (/__media/ fetch -> decodeAudioData -> mono mixdown,
// cached per mediaId in wordAudioCache, cleared on project change) and only
// decodes media the CURRENT index pass flags `estimated` - once per media per
// session (fmPcmTried; a decode that fails is never retried, the
// timeAllCues failedMedia precedent), fire-and-forget: the first result set
// renders on the engine's documented even-distribution fallback, and when a
// decode lands the live query re-runs with the sharper timings. Decode
// failures warn once per media; the words stay searchable either way. For
// giant transcripts the headless CLI path (`transcript-search`) remains the
// heavy route - the GUI never blocks a keystroke on a decode.
//
// INDEX FRESHNESS: buildSearchIndex re-runs per search (pure, bounded by the
// transcript size) - the transcript editor and the caption tools mutate cues
// between searches, and a cached index would hunt words that no longer
// exist. The index + last results are exposed as ?dev=1 hooks.

let fmLastResults = null;        // last {query, hits, warnings, suggestions, indexedMedia, unindexedMedia} (dev hook)
let fmLastIndex = null;          // last buildSearchIndex result (dev hook)
let fmDebounce = null;           // live-query debounce handle (~250ms)
let fmPcmLoading = false;        // re-entrance guard for the lazy PCM pass
// PCM decode attempts: once per media per session (a failed decode is never
// retried - the timeAllCues failedMedia precedent; media ids never cross
// projects, so a stale id is harmless). wordAudioCache itself is cleared on
// project change, so a re-decode after a project swap still happens.
const fmPcmTried = new Set();

const FM_DEBOUNCE_MS = 250;   // live search debounce (the task spec's ~250ms)
const FM_BROLL_LIMIT = 6;     // b-roll strip rows (the engine default is 10)
const FM_BADGE_KEY = {        // explicit key map: every t() call stays literal
  timed: 'find.badge.timed',
  estimated: 'find.badge.estimated',
  none: 'find.badge.none'
};

// mm:ss.s timecode for the hit rows (the spec's format; an hours prefix
// appears past 1h). Rounded to tenths via integer math so 59.96 never reads
// "00:60.0".
function fmTC(sec) {
  let s = Number(sec);
  if (!Number.isFinite(s) || s < 0) s = 0;
  const tenths = Math.round(s * 10);
  const h = Math.floor(tenths / 36000);
  const m = Math.floor((tenths % 36000) / 600);
  const rest = ((tenths % 600) / 10).toFixed(1);
  return (h > 0 ? h + ':' : '') + String(m).padStart(2, '0') + ':' + rest.padStart(4, '0');
}

// The engine's context snippet is plain display text with *asterisk* term
// markers. ESCAPE EVERYTHING first (&, <, >, "), then the only markup this
// can ever produce is <mark> around the engine's own term pairs - the hit
// rows stay injection-proof no matter what the transcript says.
function fmMarkContext(context) {
  const esc = String(context == null ? '' : context)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
  return esc.replace(/\*([^*]+)\*/g, '<mark>$1</mark>');
}

function fmBadge(kind) {
  const b = document.createElement('span');
  b.className = 'fm-badge ' + kind;
  b.textContent = t(FM_BADGE_KEY[kind] || FM_BADGE_KEY.none);
  return b;
}

// Project media the index does NOT cover (the CLI transcript-search
// indexedMedia/unindexedMedia split, GUI-local): drives the guidance list.
function fmUnindexedMedia(index) {
  return (Array.isArray(state.project.media) ? state.project.media : [])
    .filter(m => m && typeof m.id === 'string' && !index.byMedia.has(m.id))
    .map(m => ({ id: m.id, name: typeof m.name === 'string' ? m.name : m.id }));
}

// Lazy PCM pass (the samplesByMedia decision above): decode every estimated
// media the index flags, once per media per session, fire-and-forget. When at
// least one decode lands, the live query re-runs so the hit list picks up the
// envelope-accurate timings. Never throws: failures warn once per media.
async function fmLoadPcmFor(ids) {
  if (fmPcmLoading || !ids.length) return;
  fmPcmLoading = true;
  let loaded = 0;
  try {
    for (const id of ids) {
      const media = getMedia(id);
      if (!media || wordAudioCache.has(id) || fmPcmTried.has(id)) continue;
      try {
        await getWordAudio(media); // cached per mediaId; throws on fetch/decode failure
        loaded++;
      } catch (e) {
        fmPcmTried.add(id);
        toast(t('find.pcm.fail', { name: media.name }), 'warn', 4600);
      }
    }
  } finally {
    fmPcmLoading = false;
  }
  if (loaded && $('find-modal') && !$('find-modal').classList.contains('hidden')) {
    toast(t('find.pcm.done'), 'good', 2600);
    fmRunSearch(); // sharper timings: re-run the live query
  }
}

// The hit count line (plural-free EN copy + zh {n}): one row, three states.
function fmCountText(n, hasQuery) {
  if (!hasQuery) return t('find.results.noquery');
  if (n === 1) return t('find.count.one');
  if (n > 1) return t('find.count.many', { n });
  return t('find.count.none');
}

// One result row: thumb (media-bin pattern) + name/timecode head + the
// escaped-and-marked context snippet + "＋ Add at playhead". Row click /
// Enter / Space = jump-to-moment; the add button stops propagation.
function fmRenderHits(hits) {
  const host = $('fm-results');
  if (!host) return;
  host.innerHTML = '';
  if (!hits.length) {
    const empty = document.createElement('div');
    empty.className = 'fm-results-empty';
    empty.textContent = t('find.results.empty');
    host.appendChild(empty);
    return;
  }
  for (const hit of hits) {
    const media = getMedia(hit.mediaId);
    const row = document.createElement('div');
    row.className = 'fm-hit';
    row.setAttribute('role', 'listitem');
    row.tabIndex = 0;
    row.dataset.fmid = hit.mediaId; // result-row pin (tests/automation scan dataset, not selectors)
    row.title = t('find.jump.title');
    // thumb: the media-bin thumbnail pattern (thumbUrl image, else kind icon)
    if (media && media.thumbUrl) {
      const img = document.createElement('img');
      img.className = 'media-thumb fm-hit-thumb';
      img.src = withToken(media.thumbUrl);
      img.alt = '';
      row.appendChild(img);
    } else {
      const thumb = document.createElement('div');
      thumb.className = 'media-thumb icon fm-hit-thumb';
      thumb.textContent = !media ? '❓' : media.kind === 'video' ? '🎬' : media.kind === 'audio' ? '🎵' : '🖼️';
      row.appendChild(thumb);
    }
    const main = document.createElement('div');
    main.className = 'fm-hit-main';
    const head = document.createElement('div');
    head.className = 'fm-hit-head';
    const name = document.createElement('span');
    name.className = 'fm-hit-name';
    name.textContent = media ? media.name : hit.mediaId;
    const tc = document.createElement('span');
    tc.className = 'fm-hit-tc';
    tc.textContent = fmTC(hit.time);
    head.append(name, tc);
    const ctx = document.createElement('div');
    ctx.className = 'fm-hit-ctx';
    ctx.innerHTML = fmMarkContext(hit.context); // the section's ONLY innerHTML: escaped + <mark>
    main.append(head, ctx);
    const add = document.createElement('button');
    add.className = 'mini pill';
    add.type = 'button';
    add.textContent = t('find.add');
    add.title = t('find.add.title');
    add.addEventListener('click', (e) => { e.stopPropagation(); fmAddHitMedia(hit.mediaId); });
    row.append(main, add);
    const jump = () => fmJumpToHit(hit);
    row.addEventListener('click', jump);
    // The media-bin row precedent: nested controls own their keys, and
    // stopPropagation keeps the global wireKeys shortcuts (Space = play/
    // pause) from double-firing on the row.
    row.addEventListener('keydown', (e) => {
      if (e.target !== row) return;
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); jump(); }
    });
    host.appendChild(row);
  }
}

// Jump-to-moment: the store seek + the clip highlight repaint + the timeline
// scroll nudge + the media-bin scroll/flash (all cheap, all documented above).
function fmJumpToHit(hit) {
  setPlayhead(hit.time);
  if (hit.clipId) {
    clearSelection();
    selectClip(hit.clipId, false); // the 'selection' repaint = the brief flash
  }
  // Timeline scroll nudge (window.__ncTL is timeline.js's existing export
  // hook - read-only use): only when the moment sits outside a comfortable
  // band, so nearby hits never yank the view.
  const tl = window.__ncTL;
  if (tl && tl.scrollEl && typeof tl.timeToX === 'function') {
    try {
      const x = tl.timeToX(hit.time);
      const sl = tl.scrollEl.scrollLeft;
      const vw = tl.scrollEl.clientWidth;
      if (x - sl < 120 || x - sl > vw - 120) {
        tl.scrollEl.scrollLeft = Math.max(0, x - vw * 0.35);
      }
    } catch (e) { /* the nudge is a courtesy, never a blocker */ }
  }
  // Media bin: scroll the hit's media row into view + a brief flash ring
  // (dataset scan, not a selector - media ids come from project files).
  const list = $('media-list');
  if (list) {
    const binRow = [...list.children].find(el => el.dataset && el.dataset.mid === hit.mediaId);
    if (binRow) {
      try { binRow.scrollIntoView({ block: 'nearest' }); } catch (e) { /* ignore */ }
      binRow.classList.remove('fm-flash');
      void binRow.offsetWidth; // restart the animation on repeat jumps
      binRow.classList.add('fm-flash');
      setTimeout(() => binRow.classList.remove('fm-flash'), 1000);
    }
  }
  const media = getMedia(hit.mediaId);
  setStatus(t('find.jumped', { tc: fmTC(hit.time), name: media ? media.name : hit.mediaId }));
}

// "＋ Add at playhead" for a hit/row media id: the media-bin double-click
// path (addMediaAtPlayhead -> firstTrackFor -> addClipToTrack at the
// playhead; ONE undo step, the bin's own contract).
function fmAddHitMedia(mediaId) {
  const media = getMedia(mediaId);
  if (!media) { toast(t('find.mediagone'), 'warn'); return; }
  addMediaAtPlayhead(media);
  toast(t('find.added', { name: media.name }), 'good', 2600);
}

// Index status panel: one row per project media (name + timed/estimated/
// none badges from the index) and, when anything is unindexed, the guidance
// list with the S34 🎙 ASR-audio hand-off hint (subs.asr.next, reused).
function fmRenderIndexStatus(index) {
  const host = $('fm-index');
  const unHost = $('fm-unindexed');
  if (!host) return;
  host.innerHTML = '';
  if (unHost) { unHost.innerHTML = ''; unHost.classList.add('hidden'); }
  const media = Array.isArray(state.project.media) ? state.project.media : [];
  if (!media.length) {
    const empty = document.createElement('div');
    empty.className = 'fm-results-empty';
    empty.textContent = t('find.index.empty');
    host.appendChild(empty);
    return;
  }
  for (const m of media) {
    if (!m || typeof m.id !== 'string') continue;
    const entry = index.byMedia.get(m.id);
    const row = document.createElement('div');
    row.className = 'fm-idx-row';
    const name = document.createElement('span');
    name.className = 'fm-idx-name';
    name.textContent = typeof m.name === 'string' ? m.name : m.id;
    row.appendChild(name);
    if (entry) {
      // a mixed media carries both flags (timed + estimated cues)
      if (entry.timed) row.appendChild(fmBadge('timed'));
      if (entry.estimated) row.appendChild(fmBadge('estimated'));
    } else {
      row.appendChild(fmBadge('none'));
    }
    host.appendChild(row);
  }
  const unindexed = fmUnindexedMedia(index);
  if (unindexed.length && unHost) {
    unHost.classList.remove('hidden');
    const head = document.createElement('div');
    head.className = 'fm-unindexed-head';
    head.textContent = t('find.unindexed.head');
    const ul = document.createElement('ul');
    for (const m of unindexed) {
      const li = document.createElement('li');
      li.textContent = m.name;
      ul.appendChild(li);
    }
    const hint = document.createElement('div');
    hint.className = 'fm-unindexed-hint';
    hint.textContent = t('subs.asr.next'); // the S34 hand-off hint, reused as-is
    unHost.append(head, ul, hint);
  }
}

// B-roll suggestion strip (suggestBrollFromQuery): kind badge + name +
// transcript-coverage note + "＋ Add at playhead". Empty = the static hint.
function fmRenderBroll(suggestions) {
  const host = $('fm-broll');
  const empty = $('fm-broll-empty');
  if (!host) return;
  host.innerHTML = '';
  if (!suggestions.length) {
    if (empty) empty.classList.remove('hidden');
    return;
  }
  if (empty) empty.classList.add('hidden');
  for (const s of suggestions) {
    const row = document.createElement('div');
    row.className = 'fm-broll-row';
    const kind = document.createElement('span');
    kind.className = 'fm-broll-kind';
    kind.textContent = mediaKindBadge({ kind: s.kind }); // bin-consistent VIDEO/IMAGE/AUDIO token
    const main = document.createElement('div');
    main.className = 'fm-broll-main';
    const name = document.createElement('span');
    name.className = 'fm-broll-name';
    name.textContent = s.name || s.id;
    const meta = document.createElement('span');
    meta.className = 'fm-broll-meta';
    meta.textContent = s.indexed ? t('find.broll.indexed') : t('find.broll.notindexed');
    main.append(name, meta);
    const add = document.createElement('button');
    add.className = 'mini pill';
    add.type = 'button';
    add.textContent = t('find.add');
    add.title = t('find.add.title');
    add.addEventListener('click', () => fmAddHitMedia(s.id));
    row.append(kind, main, add);
    host.appendChild(row);
  }
}

// The live search: rebuild the index, kick the lazy PCM pass, run querySearch
// + suggestBrollFromQuery, paint everything. Called by the debounced input,
// the whole-word toggle, the open action and the PCM re-run.
function fmRunSearch() {
  if (!state.project || !$('fm-results')) return;
  const query = String($('fm-query').value || '');
  const wholeWord = $('fm-ww').checked;

  const index = buildSearchIndex(state.project); // fresh per search (documented above)
  fmLastIndex = index;
  fmRenderIndexStatus(index);

  // Lazy PCM: estimated media decode in the background (once per media); the
  // pass below already runs on the even-distribution fallback.
  const needPcm = [];
  for (const [mediaId, entry] of index.byMedia) {
    if (entry && entry.estimated && !wordAudioCache.has(mediaId) && !fmPcmTried.has(mediaId) && getMedia(mediaId)) {
      needPcm.push(mediaId);
    }
  }
  if (needPcm.length && !fmPcmLoading) {
    setStatus(t('find.pcm.status'));
    void fmLoadPcmFor(needPcm); // fire-and-forget; re-runs the query when PCM lands
  }

  const warnings = index.warnings.slice();
  let hits = [];
  let suggestions = [];
  if (query.trim()) {
    // PCM provider: whatever the cache holds for the indexed media (the
    // engine ignores ids it does not know; FULL-FILE samples, its contract).
    const samplesByMedia = new Map();
    for (const [mediaId] of index.byMedia) {
      const rec = wordAudioCache.get(mediaId);
      if (rec) samplesByMedia.set(mediaId, rec);
    }
    const res = querySearch(index, state.project, query, { wholeWord });
    hits = res.hits;
    warnings.push(...res.warnings);
    suggestions = suggestBrollFromQuery(index, state.project.media || [], query, { limit: FM_BROLL_LIMIT }).suggestions;
  }

  fmLastResults = {
    query,
    hits,
    warnings,
    suggestions,
    indexedMedia: [...index.byMedia.keys()].map(id => {
      const m = getMedia(id);
      return { id, name: m ? m.name : id };
    }),
    unindexedMedia: fmUnindexedMedia(index)
  };

  fmRenderHits(hits);
  fmRenderBroll(suggestions);
  const countEl = $('fm-count');
  if (countEl) countEl.textContent = fmCountText(hits.length, !!query.trim());
  const warnEl = $('fm-warnings');
  if (warnEl) {
    warnEl.textContent = warnings.length ? t('find.warnings', { list: warnings.join(' · ') }) : '';
  }
}

function openFindMoment() {
  if (!state.project) return;
  $('fm-query').value = '';
  $('fm-ww').checked = false;
  if (fmDebounce) { clearTimeout(fmDebounce); fmDebounce = null; }
  $('find-modal').classList.remove('hidden');
  fmRunSearch(); // paints the index status + the no-query guidance
}

function closeFindMoment() {
  const m = $('find-modal');
  if (m) m.classList.add('hidden');
}

function wireFindMoment() {
  $('btn-findmoment').addEventListener('click', openFindMoment);
  $('fm-close').addEventListener('click', closeFindMoment);
  $('fm-cancel').addEventListener('click', closeFindMoment);
  // Live search: ~250ms debounce on the query (the task spec's cadence),
  // the whole-word toggle re-runs immediately (one checkbox, one query).
  $('fm-query').addEventListener('input', () => {
    if (fmDebounce) clearTimeout(fmDebounce);
    fmDebounce = setTimeout(fmRunSearch, FM_DEBOUNCE_MS);
  });
  $('fm-ww').addEventListener('change', () => fmRunSearch());
}

function openShorts() {
  if (!state.project) return;
  $('sh-count').value = String(shCount);
  $('sh-count-val').textContent = String(shCount);
  $('sh-target').value = String(shTargetSec);
  $('sh-target-val').textContent = `${shTargetSec}s`;
  // Sprint 24B: the fit choice resets to the engine default every open (blur
  // when the project aspect differs from 9:16); the caption style persists.
  shFitMode = null;
  renderShortsPipelineControls();
  $('shorts-modal').classList.remove('hidden');
  runShortsAnalysis(); // auto-run on open, like Auto Cut / Scene cuts
}

function wireShorts() {
  $('btn-shorts').addEventListener('click', openShorts);
  $('sh-close').addEventListener('click', () => $('shorts-modal').classList.add('hidden'));
  $('sh-cancel').addEventListener('click', () => $('shorts-modal').classList.add('hidden'));
  $('sh-analyze').addEventListener('click', runShortsAnalysis);
  $('sh-go').addEventListener('click', createShortTracks);
  // Sprint 24B: the repurposing batch action
  $('sh-exportall').addEventListener('click', () => { exportAllShorts(); });
  // planning is synchronous and cheap: re-run immediately, no debounce
  $('sh-count').addEventListener('input', () => {
    shCount = parseInt($('sh-count').value, 10) || 3;
    $('sh-count-val').textContent = String(shCount);
    runShortsAnalysis();
  });
  $('sh-target').addEventListener('input', () => {
    shTargetSec = parseInt($('sh-target').value, 10) || 50;
    $('sh-target-val').textContent = `${shTargetSec}s`;
    runShortsAnalysis();
  });
}

// ---------- title card ----------
let cardStyleId = CARD_STYLES[0].id;
let cardPreviewTimer = null;

function renderCardStyles() {
  const host = $('cd-styles');
  if (!host) return;
  host.innerHTML = '';
  for (const st of CARD_STYLES) {
    const b = document.createElement('button');
    b.className = 'style-chip' + (cardStyleId === st.id ? ' active' : '');
    const sw = document.createElement('span');
    sw.className = 'style-swatch';
    for (const c of [st.from, st.to]) {
      const i = document.createElement('i');
      i.style.background = c;
      sw.appendChild(i);
    }
    const label = document.createElement('span');
    label.textContent = dataLabel('cardstyle', st.id, null, st.label);
    b.append(sw, label);
    b.addEventListener('click', () => { cardStyleId = st.id; renderCardStyles(); scheduleCardPreview(); });
    host.appendChild(b);
  }
}

function renderCardTemplates() {
  const sel = $('cd-template');
  if (!sel) return;
  sel.innerHTML = '';
  const custom = document.createElement('option');
  custom.value = '';
  custom.textContent = t('card.custom');
  sel.appendChild(custom);
  for (const t of CARD_TEMPLATES) {
    const o = document.createElement('option');
    o.value = t.id;
    o.textContent = `${dataLabel('cardtpl', t.id, 'label', t.label)} — “${dataLabel('cardtpl', t.id, 'title', t.title)}”`;
    sel.appendChild(o);
  }
}

function cardDims() {
  const p = state.project;
  const max = 1080;
  const ratio = p.width / p.height;
  if (ratio >= 1) return { width: max, height: Math.round(max / ratio) };
  return { width: Math.round(max * ratio), height: max };
}

function scheduleCardPreview() {
  if (cardPreviewTimer) clearTimeout(cardPreviewTimer);
  cardPreviewTimer = setTimeout(drawCardPreview, 120);
}

function drawCardPreview() {
  const cv = $('cd-preview');
  if (!cv) return;
  const p = state.project;
  const ratio = p.width / p.height;
  const box = 300;
  const w = ratio >= 1 ? box : Math.round(box * ratio);
  const h = ratio >= 1 ? Math.round(box / ratio) : box;
  cv.width = w;
  cv.height = h;
  const dims = cardDims();
  const dataUrl = drawCard({
    title: $('cd-title').value || 'wait for it…',
    subtitle: $('cd-subtitle').value,
    styleId: cardStyleId,
    width: dims.width,
    height: dims.height
  });
  const img = new Image();
  img.onload = () => {
    const ctx = cv.getContext('2d');
    ctx.clearRect(0, 0, cv.width, cv.height);
    ctx.drawImage(img, 0, 0, cv.width, cv.height);
  };
  img.src = dataUrl;
}

function openCardModal() {
  renderCardTemplates();
  renderCardStyles();
  const t = CARD_TEMPLATES[0];
  $('cd-title').value = t.title;
  $('cd-subtitle').value = t.subtitle;
  $('cd-template').value = t.id;
  $('cd-length').value = 3;
  $('cd-insert').checked = true;
  drawCardPreview();
  $('card-modal').classList.remove('hidden');
}

async function createCard() {
  const title = $('cd-title').value.trim();
  if (!title) { toast(t('card.nottitle'), 'warn'); return; }
  const dims = cardDims();
  const dataUrl = drawCard({
    title,
    subtitle: $('cd-subtitle').value,
    styleId: cardStyleId,
    width: dims.width,
    height: dims.height
  });
  try {
    const p = await window.api.saveCard(dataUrl, cardFileName(title));
    const [media] = await importMedia([p]);
    renderMediaBin();
    if (!media) throw new Error('could not import the card');
    if ($('cd-insert').checked) {
      const clip = insertCard(media.id, state.playhead, parseFloat($('cd-length').value) || 3, { fadeIn: 0.25, fadeOut: 0.25 });
      if (!clip) toast(t('card.binofallback'), 'warn', 4200);
      else {
        toast(t('card.added'), 'good');
        setStatus(t('card.inserted'));
        refreshPreviewEmpty();
      }
    } else {
      toast(t('card.saved'), 'good');
    }
    $('card-modal').classList.add('hidden');
    switchTab('media');
  } catch (e) {
    toast(t('card.createfail', { message: e.message }), 'bad', 5000);
  }
}

function wireCard() {
  $('cd-close').addEventListener('click', () => $('card-modal').classList.add('hidden'));
  $('cd-cancel').addEventListener('click', () => $('card-modal').classList.add('hidden'));
  $('cd-go').addEventListener('click', createCard);
  $('cd-title').addEventListener('input', scheduleCardPreview);
  $('cd-subtitle').addEventListener('input', scheduleCardPreview);
  $('cd-template').addEventListener('change', (e) => {
    const t = CARD_TEMPLATES.find(x => x.id === e.target.value);
    if (t) {
      $('cd-title').value = dataLabel('cardtpl', t.id, 'title', t.title);
      $('cd-subtitle').value = dataLabel('cardtpl', t.id, 'subtitle', t.subtitle);
    }
    scheduleCardPreview();
  });
}

// ---------- templates & brand kit (Sprint 6) ----------
// The Templates modal is the GUI half of templates.js: pick a template, tune
// the copy + brand palette, watch a live preview, then insert. Card-kind
// templates reuse the exact title-card pipeline (drawCard -> saveCard ->
// importMedia -> insertCard); the lower third splits the clip under the
// playhead and patches clip.title per phase (the engine's documented glue).
let tplId = TEMPLATE_CATALOG[0].id;
let tplPaletteId = BRAND_PALETTES[0].id;
let tplPreviewTimer = null;

function tplCurrent() {
  // Sprint 34: the sponsor block is a pseudo-template (SPONSOR_TEMPLATE) -
  // same list/form machinery, but its plan is a bundle fragment.
  if (tplId === 'sponsor') return SPONSOR_TEMPLATE;
  return templateById(tplId) || TEMPLATE_CATALOG[0];
}

// Form -> engine opts. The project frame size keeps cards on-brand with the
// preview (same cardDims() the title-card modal uses).
function tplOpts() {
  const t = tplCurrent();
  const dims = cardDims();
  const opts = {
    text: $('tpl-title').value,
    duration: parseFloat($('tpl-duration').value),
    width: dims.width,
    height: dims.height,
    palette: tplPaletteId
  };
  // outro turns the handle field into its @chip; the sponsor block (S34) uses
  // it as the sponsor @handle on the lower third; every other template uses
  // the subtitle field (lower third reads it as the "role").
  if (t.id === 'outro') opts.handle = $('tpl-handle').value;
  else if (t.id === 'sponsor') { opts.handle = $('tpl-handle').value; opts.subtitle = $('tpl-subtitle').value; }
  else opts.subtitle = $('tpl-subtitle').value;
  return opts;
}

function renderTplList() {
  const host = $('tpl-list');
  if (!host) return;
  host.innerHTML = '';
  for (const tpl of TEMPLATE_CATALOG) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'tpl-item' + (tplId === tpl.id ? ' active' : '');
    const head = document.createElement('span');
    head.className = 'tpl-item-head';
    const name = document.createElement('b');
    name.textContent = dataLabel('template', tpl.id, 'name', tpl.name);
    const kind = document.createElement('span');
    kind.className = 'tpl-kind';
    kind.textContent = tpl.kind === 'card' ? t('templates.kind.card') : t('templates.kind.onclip');
    head.append(name, kind);
    const desc = document.createElement('span');
    desc.className = 'tpl-item-desc';
    desc.textContent = dataLabel('template', tpl.id, 'description', tpl.description);
    b.append(head, desc);
    b.addEventListener('click', () => {
      if (tplId === tpl.id) return;
      tplId = tpl.id;
      applyTplDefaults();
      renderTplList();
    });
    host.appendChild(b);
  }
  // Sprint 34 (task-70): the sponsor block rides the same list as a bundle
  // item (disclaimer card + brand-safe lower third + loudness preset). It is
  // deliberately NOT a TEMPLATE_CATALOG entry - the catalog keeps its pure
  // card|overlay plan contract - so the item is appended here.
  const sp = document.createElement('button');
  sp.type = 'button';
  sp.className = 'tpl-item' + (tplId === 'sponsor' ? ' active' : '');
  const spHead = document.createElement('span');
  spHead.className = 'tpl-item-head';
  const spName = document.createElement('b');
  spName.textContent = dataLabel('template', 'sponsor', 'name', SPONSOR_TEMPLATE.name);
  const spKind = document.createElement('span');
  spKind.className = 'tpl-kind';
  spKind.textContent = t('templates.kind.bundle');
  spHead.append(spName, spKind);
  const spDesc = document.createElement('span');
  spDesc.className = 'tpl-item-desc';
  spDesc.textContent = dataLabel('template', 'sponsor', 'description', SPONSOR_TEMPLATE.description);
  sp.append(spHead, spDesc);
  sp.addEventListener('click', () => {
    if (tplId === 'sponsor') return;
    tplId = 'sponsor';
    applyTplDefaults();
    renderTplList();
  });
  host.appendChild(sp);
}

function renderTplPalettes() {
  const host = $('tpl-palettes');
  if (!host) return;
  host.innerHTML = '';
  for (const p of BRAND_PALETTES) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'style-chip' + (tplPaletteId === p.id ? ' active' : '');
    const sw = document.createElement('span');
    sw.className = 'style-swatch';
    for (const c of [p.from, p.to, p.accent]) {
      const i = document.createElement('i');
      i.style.background = c;
      sw.appendChild(i);
    }
    const label = document.createElement('span');
    label.textContent = dataLabel('palette', p.id, null, p.name);
    b.append(sw, label);
    b.addEventListener('click', () => {
      tplPaletteId = p.id;
      renderTplPalettes();
      renderTplPreview();
    });
    host.appendChild(b);
  }
}

// Refill the form from the selected template's defaults and refresh preview.
function applyTplDefaults() {
  const tpl = tplCurrent();
  // Sprint 34: the sponsor block's defaults live in SPONSOR_DEFAULTS (the
  // bundle is not a catalog entry, so defaultTemplateOpts does not know it).
  const o = tpl.id === 'sponsor'
    ? { text: SPONSOR_DEFAULTS.title, subtitle: SPONSOR_DEFAULTS.subtitle, handle: '', duration: SPONSOR_DEFAULTS.duration }
    : (defaultTemplateOpts(tpl.id) || { text: '', subtitle: '', handle: '', duration: 3 });
  $('tpl-title').value = o.text;
  $('tpl-subtitle').value = o.subtitle;
  $('tpl-handle').value = o.handle;
  $('tpl-duration').value = String(o.duration);
  $('tpl-duration-val').textContent = `${Number(o.duration).toFixed(1)}s`;
  $('tpl-subtitle-label').textContent =
    tpl.id === 'lowerthird' ? t('templates.role')
      : tpl.id === 'sponsor' ? t('templates.sponsor.disclaimer')
        : t('templates.subtitle');
  $('tpl-subtitle-row').classList.toggle('hidden', tpl.id === 'hook');
  // the handle field is the outro @chip and the sponsor-block @handle (S34)
  $('tpl-handle-row').classList.toggle('hidden', tpl.id !== 'outro' && tpl.id !== 'sponsor');
  renderTplPreview();
}

function scheduleTplPreview() {
  if (tplPreviewTimer) clearTimeout(tplPreviewTimer);
  tplPreviewTimer = setTimeout(renderTplPreview, 150);
}

function renderTplWarnings(plan) {
  const el = $('tpl-warnings');
  if (!el) return;
  el.innerHTML = '';
  if (!plan) return;
  const head = document.createElement('div');
  const b = document.createElement('b');
  b.textContent = tplCurrent().name;
  head.append(b, document.createTextNode(
    plan.clips.length === 1
      ? t('templates.warnclip.one', { dur: fmtDur(plan.total) })
      : t('templates.warnclip.many', { n: plan.clips.length, dur: fmtDur(plan.total) })));
  el.appendChild(head);
  for (const w of plan.warnings) {
    const line = document.createElement('div');
    line.textContent = t('templates.warnline', { w });
    el.appendChild(line);
  }
}

function renderTplPreview() {
  const t = tplCurrent();
  const plan = buildTemplate(t.id, tplOpts());
  renderTplWarnings(plan);
  const cv = $('tpl-preview');
  const box = $('tpl-overlay-preview');
  if (!cv || !box) return;
  if ((t.kind === 'card' || t.kind === 'bundle') && plan.clips.length) {
    // real card render, same mechanism as the title-card preview (the sponsor
    // bundle's first clip is its disclaimer card - S34)
    box.classList.add('hidden');
    cv.classList.remove('hidden');
    const p = state.project;
    const ratio = p.width / p.height;
    const boxPx = 240;
    const w = ratio >= 1 ? boxPx : Math.round(boxPx * ratio);
    const h = ratio >= 1 ? Math.round(boxPx / ratio) : boxPx;
    cv.width = w;
    cv.height = h;
    const dataUrl = drawCard(plan.clips[0].cardOpts);
    const img = new Image();
    img.onload = () => {
      const ctx = cv.getContext('2d');
      ctx.clearRect(0, 0, cv.width, cv.height);
      ctx.drawImage(img, 0, 0, cv.width, cv.height);
    };
    img.src = dataUrl;
  } else {
    // overlay template: a palette-styled mock-up box (cheap, no canvas)
    cv.classList.add('hidden');
    box.classList.remove('hidden');
    const pal = paletteById(tplPaletteId);
    box.style.background = `linear-gradient(135deg, ${pal.from}, ${pal.to})`;
    const bar = box.querySelector('.tpl-lt-bar');
    if (bar) {
      bar.style.background = pal.accent;
      const phase2 = plan.clips[1];
      bar.textContent = phase2 && phase2.titlePatch ? phase2.titlePatch.text : '';
    }
  }
}

// The clip the lower third should style: footage under the playhead, video
// tracks first (that is where B-roll and main footage live).
function clipAtPlayhead() {
  const tracks = state.project.tracks;
  for (const pass of [t => t.kind === 'video' && !t.locked, t => !t.locked]) {
    for (const track of tracks) {
      if (!pass(track)) continue;
      const clip = getClipAt(track, state.playhead);
      if (clip) return clip;
    }
  }
  return null;
}

// Documented overlay glue: split the underlying clip at the phase boundary,
// then Object.assign(clip.title, titlePatch) so each phase owns its own clip
// (exactly the patch shape store.applyMontage already applies).
function applyOverlayPlan(plan, clip) {
  const boundary = overlayPhaseBoundary(plan);
  let second = null;
  let note = '';
  if (boundary != null) {
    const end = clipEnd(clip);
    if (boundary > clip.start + 0.05 && boundary < end - 0.05) {
      second = splitClipAt(clip, boundary);
      if (second) {
        // splitClipAt replaced the original clip with two halves on the track;
        // re-fetch the first half (it still covers the playhead) so the patch
        // lands on the object that is actually in the project.
        const track = findClipTrack(second.id);
        const first = track ? getClipAt(track, state.playhead) : null;
        if (first) Object.assign(first.title, plan.clips[0].titlePatch);
      }
    }
    if (!second) note = t('templates.ltshort');
  }
  if (!second) {
    // no split happened: one history step covers the title patch
    pushHistory();
    Object.assign(clip.title, plan.clips[0].titlePatch);
    emit('change');
  } else {
    Object.assign(second.title, plan.clips[1].titlePatch);
  }
  if (note) toast(note, 'warn', 5200);
  toast(t('templates.ltadded'), 'good');
  setStatus(t('templates.ltstatus', { tc: fmtTC(state.playhead, state.project.fps) }));
  refreshPreviewEmpty();
}

async function insertTemplate() {
  const tpl = tplCurrent();
  // Sprint 34 (task-70): the sponsor bundle has its own apply flow (card +
  // lower third + mix patch + 🤝 marker) - see insertSponsorBlock below.
  if (tpl.id === 'sponsor') { insertSponsorBlock(); return; }
  const plan = buildTemplate(tpl.id, tplOpts());
  renderTplWarnings(plan);
  if (!plan || !plan.clips.length) { toast(t('templates.noplan'), 'bad'); return; }
  if (tpl.kind === 'card') {
    const clipPlan = plan.clips[0];
    try {
      const dataUrl = drawCard(clipPlan.cardOpts);
      const p = await window.api.saveCard(dataUrl, cardFileName(clipPlan.cardOpts.title));
      const [media] = await importMedia([p]);
      renderMediaBin();
      if (!media) throw new Error('could not import the card');
      const at = $('tpl-at-end').checked ? timelineDuration() : state.playhead;
      const clip = insertCard(media.id, at, clipPlan.duration, { fadeIn: 0.25, fadeOut: 0.25 });
      if (!clip) {
        toast(t('card.binofallback'), 'warn', 4200);
      } else {
        toast(t('templates.added', { name: tpl.name }), 'good');
        setStatus(t('templates.inserted', { name: tpl.name, tc: fmtTC(at, state.project.fps) }));
        refreshPreviewEmpty();
      }
      $('templates-modal').classList.add('hidden');
    } catch (e) {
      toast(t('card.createfail', { message: e.message }), 'bad', 5000);
    }
    return;
  }
  // overlay template: needs footage under the playhead to style
  const clip = clipAtPlayhead();
  if (!clip) {
    toast(t('templates.ltneedclip'), 'warn', 4600);
    return;
  }
  applyOverlayPlan(plan, clip);
  $('templates-modal').classList.add('hidden');
}

// Sprint 34 (task-70): one-click sponsor block at the playhead. The plan
// fragment (templates.js buildSponsorBlock) carries three pieces and the glue
// applies each with the EXISTING machinery:
//   - the disclaimer card rides the title-card pipeline (drawCard ->
//     saveCard -> importMedia -> insertCard, exactly the card-template path),
//   - the brand-safe lower third patches clip.title of the footage that
//     follows the card: splitClipAt splits the underlying clip at the overlay
//     window's boundaries (start when the reconcile fade-overlap leaves the
//     footage starting under the card; end to trim the tail) and the middle
//     clip takes the titlePatch (the documented store.applyMontage patch
//     shape - the two-phase lower-third precedent),
//   - plan.mixPatch ({loudnorm: true, voicePreset}) rides store.setMix - the
//     PROJECT mix IS the loudness mechanism (validate.js MIX_DEFAULTS /
//     VOICE_PRESETS; exporter.js runs loudnorm=I=-14:TP=-1.5:LRA=11 on the
//     final mix + VOICE_PRESET_FILTERS on the combined voice at export). The
//     engine has no clip-level loudness, so the sponsor block configures the
//     project mix and toasts what it changed - documented here on purpose.
// A 🤝 marker at the playhead records the block for the upload-metadata
// convention (uploadmeta.js SPONSOR_MARKER_PREFIX): the chapters export and
// the description skeleton's sponsor-disclaimer slot both key off it.
async function insertSponsorBlock() {
  const plan = buildSponsorBlock(tplOpts());
  renderTplWarnings(plan);
  if (!plan || !plan.clips.length) { toast(t('templates.noplan'), 'bad'); return; }
  const cardPlan = plan.clips.find(c => c.mediaKind === 'card');
  const overlayPlan = plan.clips.find(c => c.mediaKind === 'overlay');
  const at = state.playhead;
  try {
    const dataUrl = drawCard(cardPlan.cardOpts);
    const p = await window.api.saveCard(dataUrl, cardFileName(cardPlan.cardOpts.title));
    const [media] = await importMedia([p]);
    renderMediaBin();
    if (!media) throw new Error('could not import the card');
    const clip = insertCard(media.id, at, cardPlan.duration, { fadeIn: 0.25, fadeOut: 0.25 });
    if (!clip) toast(t('card.binofallback'), 'warn', 4200);
    // brand-safe lower third over the footage that follows the card
    let ltApplied = false;
    if (overlayPlan && clip) {
      const ltStart = at + cardPlan.duration;
      const ltEnd = ltStart + overlayPlan.duration;
      const track = state.project.tracks.find(tr => tr.kind === 'video' && !tr.locked);
      let target = track ? getClipAt(track, ltStart + 0.05) : null;
      if (target && target.id === clip.id) target = null; // nothing after the card
      if (target) {
        // reconcileClips may leave the footage starting UNDER the card (the
        // fade-overlap branch): split at the overlay window's start so the
        // lower third only owns its own slot - the two-phase lower-third
        // precedent (splitClipAt + clip.title patch).
        if (target.start < ltStart - 0.05) {
          const second = splitClipAt(target, ltStart);
          if (second) {
            const t2 = findClipTrack(second.id);
            target = t2 ? getClipAt(t2, ltStart + 0.05) : null;
          }
        }
        if (target && target.id !== clip.id) {
          const end = clipEnd(target);
          // trim the tail past the overlay window so the lower third does not
          // outlive its slot on the clip
          if (ltEnd < end - 0.05) splitClipAt(target, ltEnd);
          const t3 = findClipTrack(target.id);
          const mid = t3 ? t3.clips.find(c => c.id !== clip.id && c.start >= ltStart - 0.05 && c.start < ltEnd) : null;
          if (mid) {
            pushHistory();
            Object.assign(mid.title, overlayPlan.titlePatch);
            emit('change');
            ltApplied = true;
          }
        }
      }
      if (!ltApplied) toast(t('sponsor.nofootage'), 'warn', 5200);
    }
    // loudness + voice finishing: the project mix mechanism (see above)
    if (plan.mixPatch) {
      setMix(plan.mixPatch);
      // static key map: the i18n extraction scan reads every quoted key in
      // this file, so the preset label keys stay literal object values
      const presetKey = { podcast: 'studio.voicepreset.podcast', punchy: 'studio.voicepreset.punchy', asmr: 'studio.voicepreset.asmr' }[plan.mixPatch.voicePreset];
      const presetLabel = presetKey ? t(presetKey) : '';
      toast(t('sponsor.mix', { preset: presetLabel }), 'info', 5600);
    }
    // 🤝 marker: records the block for the upload-metadata convention
    const handleRaw = String(tplOpts().handle || '').trim();
    addMarker(at, `${SPONSOR_MARKER_PREFIX} Sponsor${handleRaw ? ' · @' + handleRaw : ''}`);
    toast(t('sponsor.inserted', { tc: fmtTC(at, state.project.fps) }), 'good');
    setStatus(t('sponsor.status', { tc: fmtTC(at, state.project.fps) }));
    refreshPreviewEmpty();
    $('templates-modal').classList.add('hidden');
  } catch (e) {
    toast(t('card.createfail', { message: e.message }), 'bad', 5000);
  }
}

function openTemplates() {
  // Sprint 34: 'sponsor' is a valid selection even though it is not a
  // TEMPLATE_CATALOG id - keep it instead of resetting to the first template.
  if (tplId !== 'sponsor' && !templateById(tplId)) tplId = TEMPLATE_CATALOG[0].id;
  renderTplList();
  renderTplPalettes();
  applyTplDefaults();
  $('templates-modal').classList.remove('hidden');
}

function wireTemplates() {
  $('btn-templates').addEventListener('click', openTemplates);
  $('tpl-close').addEventListener('click', () => $('templates-modal').classList.add('hidden'));
  $('tpl-cancel').addEventListener('click', () => $('templates-modal').classList.add('hidden'));
  $('tpl-insert').addEventListener('click', insertTemplate);
  $('tpl-title').addEventListener('input', scheduleTplPreview);
  $('tpl-subtitle').addEventListener('input', scheduleTplPreview);
  $('tpl-handle').addEventListener('input', scheduleTplPreview);
  $('tpl-duration').addEventListener('input', () => {
    $('tpl-duration-val').textContent = `${(parseFloat($('tpl-duration').value) || 0).toFixed(1)}s`;
    scheduleTplPreview();
  });
}

// ---------- format picker ----------
function openFormatModal() {
  const host = $('format-grid');
  host.innerHTML = '';
  for (const p of PROJECT_PRESETS) {
    const b = document.createElement('button');
    b.className = 'preset-card' + (state.project.preset === p.id ? ' active' : '');
    const emoji = document.createElement('span');
    emoji.className = 'preset-emoji';
    emoji.textContent = p.emoji;
    const copy = document.createElement('span');
    const name = document.createElement('b');
    name.textContent = dataLabel('preset', p.id, 'label', p.label);
    const aspect = document.createElement('span');
    aspect.className = 'preset-aspect';
    aspect.textContent = `${p.aspect} · ${p.width}×${p.height}`;
    const blurb = document.createElement('span');
    blurb.className = 'preset-blurb';
    blurb.textContent = dataLabel('preset', p.id, 'blurb', p.blurb);
    copy.append(name, aspect, blurb);
    b.append(emoji, copy);
    b.addEventListener('click', () => {
      setProjectPreset(p);
      $('format-modal').classList.add('hidden');
      renderStudio();
      updateFormatChip();
      toast(t('format.picked', { label: p.label, aspect: p.aspect }), 'good');
    });
    host.appendChild(b);
  }
  $('format-modal').classList.remove('hidden');
}

function wireFormatModal() {
  $('fmt-close').addEventListener('click', () => $('format-modal').classList.add('hidden'));
  $('fmt-cancel').addEventListener('click', () => $('format-modal').classList.add('hidden'));
}

// ---------- help ----------
// Sprint 19A: every label/keys-column string that carries words goes through
// t(); pure shortcut tokens ("Space", "Ctrl + K", "← →") stay literal.
function openHelp() {
  const host = $('help-body');
  if (!host) return;
  const groups = [
    [t('help.group.playback'), [
      [t('help.row.play'), 'Space'],
      [t('help.row.rewind'), 'J · K · L'],
      [t('help.row.frame'), '← →'],
      [t('help.row.frames10'), 'Shift + ← →'],
      [t('help.row.jump'), 'Home · End'],
      [t('help.row.loop'), t('help.row.loop.keys')]
    ]],
    [t('help.group.editing'), [
      [t('help.row.import'), 'Ctrl + I'],
      [t('help.row.split'), 'Ctrl + K'],
      [t('help.row.razor'), 'R · V'],
      [t('help.row.delete'), 'Del'],
      [t('help.row.ripple'), t('help.row.ripple.keys')],
      [t('help.row.undoredo'), 'Ctrl + Z / Ctrl + Y'],
      [t('help.row.marker'), t('help.row.marker.keys')],
      [t('help.row.fit'), 'F'],
      [t('help.row.selectall'), 'Ctrl + A'],
      [t('help.row.zoom'), 'Ctrl + wheel'],
      [t('help.row.zoomfit'), 'Ctrl + 0'],
      // S19-B: dialogs and menus close with Esc (focus returns where it was)
      [t('help.row.escdialog'), 'Esc']
    ]],
    [t('help.group.creator'), [
      [t('help.row.card'), 'Ctrl + T'],
      [t('help.row.templates'), 'Ctrl + Shift + B'],
      [t('help.row.montage'), 'Ctrl + M'],
      [t('help.row.autocut'), 'Ctrl + Shift + X'],
      // Sprint 29B: the Auto Cut review flow (keep/skip cuts, protect pauses)
      [t('help.row.autocutreview'), t('help.row.autocutreview.keys')],
      [t('help.row.scenecuts'), 'Ctrl + Shift + D'],
      [t('help.row.multicam'), t('help.row.multicam.keys')],
      // Sprint 33B: podcast multicam auto-switch + drift correction (inside the
      // Multicam modal - ⚡ Audio-switch plan, 🎯 Drift correction)
      [t('help.row.multicam.auto'), t('help.row.multicam.auto.keys')],
      [t('help.row.covers'), t('help.row.covers.keys')],
      // Sprint 48 (task-86): the plan registry cap UX (count chip + explain)
      [t('help.row.coverplans'), t('help.row.coverplans.keys')],
      // Sprint 23B: context previews live inside the Covers modal
      [t('help.row.ctxpreview'), t('help.row.ctxpreview.keys')],
      [t('help.row.review'), t('help.row.review.keys')],
      [t('help.row.albums'), t('help.row.albums.keys')],
      // Sprint 50 (task-88): media-bin grouping (color-coded collapsible groups)
      [t('help.row.mediagroup'), t('help.row.mediagroup.keys')],
      [t('help.row.disk'), t('help.row.disk.keys')],
      [t('help.row.versions'), t('help.row.versions.keys')],
      [t('help.row.keyframes'), 'Ctrl + Shift + K'],
      [t('help.row.color'), t('help.row.color.keys')],
      [t('help.row.shorts'), 'Ctrl + Shift + H'],
      // Sprint 24B: Repurposing Pipeline 2.0 lives inside the Shorts dialog
      [t('help.row.shorts24'), t('help.row.shorts24.keys')],
      // Sprint 32B: Shorts Factory v2 - score breakdown, reframe bias, cover/title
      [t('help.row.shorts32'), t('help.row.shorts32.keys')],
      // Sprint 31B: the publish pack - one-click weekly bundle rendering
      [t('help.row.publishpack'), t('help.row.publishpack.keys')],
      [t('help.row.saveframe'), 'Ctrl + Shift + E'],
      [t('help.row.safezone'), 'Ctrl + Shift + G'],
      [t('help.row.punchy'), t('help.row.punchy.keys')],
      [t('help.row.wordtiming'), t('help.row.wordtiming.keys')],
      // Sprint 34 (task-70): sponsor block (Templates dialog) + upload
      // metadata & ASR audio hand-off (Captions tab)
      [t('help.row.sponsor'), t('help.row.sponsor.keys')],
      [t('help.row.chapters'), t('help.row.chapters.keys')],
      [t('help.row.asr'), t('help.row.asr.keys')],
      // Sprint 37B: spoken-word footage search (Find moment dialog)
      [t('help.row.findmoment'), t('help.row.findmoment.keys')],
      // Sprint 55B (task-98): batch from data (CSV-driven variations)
      [t('help.row.batch'), t('help.row.batch.keys')],
      // Sprint 57B (task-100): unattended batch render (dozens of renders, machine-processed)
      [t('help.row.batchrender'), t('help.row.batchrender.keys')],
      // Sprint 38B: beat-synced cutting GUI (snap-to-beats + auto-montage to beat)
      [t('help.row.snapbeats'), t('help.row.snapbeats.keys')],
      [t('help.row.bsmontage'), t('help.row.bsmontage.keys')],
      // Sprint 39B: Retention & Pacing Toolkit GUI (density histogram + holds + suggestions)
      [t('help.row.pacing'), t('help.row.pacing.keys')],
      // Sprint 40B: Audio Chain Builder GUI (per-track processing chains)
      [t('help.row.acb'), t('help.row.acb.keys')],
      // Sprint 62B (task-110): Ducking editor GUI (sidechain routing + live filter preview)
      [t('help.row.dk'), t('help.row.dk.keys')],
      // Sprint 63B (task-111): Audio-Repair Presets GUI (per-track fix-its + live filter preview)
      [t('help.row.arp'), t('help.row.arp.keys')],
      // Sprint 64B (task-112): Mastering Chain GUI (N40 workflow + composed filter preview + target compose)
      [t('help.row.mst'), t('help.row.mst.keys')],
      // Sprint 65B (task-113): Audio Metering GUI (LUFS + peak meters over the readMeter contract)
      [t('help.row.met'), t('help.row.met.keys')],
      // Sprint 54B (task-97): Macro Recorder GUI (record/replay edit sequences)
      [t('help.row.macro'), t('help.row.macro.keys')],
      // Sprint 56B (task-99): Project Template Library GUI (save/new-from-template)
      [t('help.row.projtpl'), t('help.row.projtpl.keys')],
      // Sprint 58B (task-101): Automation Chains GUI (ordered recipe/preset chains composed into ONE patch)
      [t('help.row.chain'), t('help.row.chain.keys')],
      // Sprint 61B (task-107): Per-Platform Loudness GUI (export-dialog target picker + master + measure)
      [t('help.row.loud'), t('help.row.loud.keys')],
      // Sprint 30B: subtitle export profiles + line-break preview (Captions tab)
      [t('help.row.subprofile'), t('help.row.subprofile.keys')],
      // Sprint 22: the transcript editor (word chips, selection delete, fillers)
      [t('help.row.transcript'), t('help.row.transcript.keys')],
      // Sprint 42 (task-81): transcript round 2 (bulk timing, cue search, voice replace)
      [t('help.row.transcript2'), t('help.row.transcript2.keys')],
      // Sprint 47 (task-85): the destructive in-place voice replace row
      [t('help.row.transcript3'), t('help.row.transcript3.keys')],
      [t('help.row.sfx'), t('help.row.sfx.keys')],
      [t('help.row.noise'), t('help.row.noise.keys')],
      [t('help.row.export'), 'Ctrl + E'],
      [t('help.row.shortcuts'), 'F1']
    ]],
    [t('help.group.media'), [
      [t('help.row.tags'), t('help.row.tags.keys')],
      [t('help.row.bulk'), t('help.row.bulk.keys')],
      // S19-B: the media bin is keyboard-discoverable (Tab) and operable
      [t('help.row.mediakeys'), t('help.row.mediakeys.keys')],
      [t('help.row.relink'), t('help.row.relink.keys')],
      // Sprint 26C: the batch relink wizard (disk report action row)
      [t('help.row.relinkbatch'), t('help.row.relinkbatch.keys')],
      // Sprint 27: the project health scan (disk report action row)
      [t('help.row.health'), t('help.row.health.keys')],
      [t('help.row.broll'), t('help.row.broll.keys')]
    ]],
    [t('help.group.projects'), [
      [t('help.row.new'), 'Ctrl + N'],
      [t('help.row.open'), 'Ctrl + O'],
      [t('help.row.save'), 'Ctrl + S / Ctrl + Shift + S'],
      [t('help.row.startscreen'), t('help.row.startscreen.keys')],
      // Sprint 48 (task-86): the sample-reload in-app dialog on dirty projects
      [t('help.row.sample2'), t('help.row.sample2.keys')],
      // Sprint 49 (task-87): the recent-projects quick switcher + its
      // in-app unsaved-changes guard
      [t('help.row.recent'), t('help.row.recent.keys')],
      [t('help.row.queue'), t('help.row.queue.keys')],
      // Sprint 53B (task-96): Render Queue v2 - per-row priority + deps
      [t('help.row.queuev2'), t('help.row.queuev2.keys')]
    ]]
  ];
  host.innerHTML = '';
  for (const [title, rows] of groups) {
    const g = document.createElement('div');
    g.className = 'help-group';
    const h = document.createElement('h4');
    h.textContent = title;
    g.appendChild(h);
    for (const [label, keys] of rows) {
      const row = document.createElement('div');
      row.className = 'help-row';
      const l = document.createElement('span');
      l.textContent = label;
      const k = document.createElement('kbd');
      k.textContent = keys;
      row.append(l, k);
      g.appendChild(row);
    }
    host.appendChild(g);
  }
  const tip = document.createElement('div');
  tip.className = 'help-tip';
  const img = document.createElement('img');
  img.src = 'assets/mascot-tip.png';
  img.alt = '';
  const text = document.createElement('div');
  text.innerHTML = t('help.tip'); // static catalog string
  tip.append(img, text);
  host.appendChild(tip);
  // restart the first-run guided tour from here (S8)
  const tourBtn = document.createElement('button');
  tourBtn.className = 'tbtn';
  tourBtn.style.gridColumn = '1 / -1';
  tourBtn.style.justifySelf = 'start';
  tourBtn.textContent = t('help.tour');
  tourBtn.setAttribute('aria-label', t('help.tour.aria'));
  tourBtn.addEventListener('click', () => {
    $('help-modal').classList.add('hidden');
    startTour();
  });
  host.appendChild(tourBtn);
  $('help-modal').classList.remove('hidden');
}

function wireHelp() {
  $('help-close').addEventListener('click', () => $('help-modal').classList.add('hidden'));
}

// ---------- transcript editor (Sprint 22, task-50) ----------
// PANEL-VS-DOCK DECISION (documented): this ships as a MODAL, not a fourth
// left-dock tab. (1) The left panel is a fixed 3-tab skeleton (media /
// captions / studio) that the S20-A tour + ui-wiring tests pin, and a 4th tab
// would re-plumb switchTab() for a surface used in focused bursts. (2)
// Transcript editing is a plan -> preview -> apply workflow exactly like Auto
// Cut / Shorts, which are modals. (3) The chip flow wants the full modal
// width for comfortable wrapping plus a tall virtualized viewport. The modal
// root rides the S19-B focus manager (.modal root + .hidden toggle), Esc and
// the toolbar button (Ctrl+Shift+T) open/close it like every other dialog.
//
// VIRTUALIZATION (N20): the chip flow renders only a WORD WINDOW around the
// scroll position (transcript.js computeChipWindow). The canvas height and
// the window offset ride a measured px-per-word average (EMA over rendered
// windows), so a 10k-word document keeps a few hundred chips in the DOM no
// matter where you scroll. Junk metrics fall back to the engine defaults.
const TR_OVERSCAN_WORDS = 120;  // chips rendered above/below the viewport
const TR_MIN_PAUSE_SEC = 0.4;   // pause-fallback threshold (engine default)

const trSession = {
  open: false,
  model: null,        // buildTranscriptModel(state.project) - latest
  detections: [],     // findFillerWords() over the locked-filtered plan model
  fillerLangs: 'both', // 'both' | 'en' | 'zh' - filters the BUILT-IN lists
  customFillers: '',  // raw comma-separated user fillers (any language)
  highlight: true,
  selection: null,    // { from, to } inclusive word indices
  anchor: null,       // shift-click / drag anchor index
  dragging: false,
  pxPerWord: 0,       // measured average chip footprint (EMA); 0 = unmeasured
  scrollRaf: 0,
  // Sprint 42 (task-81): bulk auto-timing + transcript search session state.
  bulkRunning: false, // the ⏱ batch is in flight (re-entrance guard)
  bulkCancel: false,  // cancel flag the batch checks between cues
  search: null        // { query, cueIndexes: Set<number>, hitCount } - null = off.
                     // The Set can go STALE after cue edits (positions shift);
                     // the next search rebuilds - the fmRunSearch freshness rule.
};

// The active filler list: the built-in lists for the picked language(s) +
// the custom input. The language select filters ONLY the built-in lists -
// custom fillers of any language always apply (findFillerWords is called
// without a langs filter so the custom entries survive).
function trFillerList() {
  const langs = trSession.fillerLangs;
  const base = langs === 'en' ? [...FILLER_WORDS.en]
    : langs === 'zh' ? [...FILLER_WORDS.zh]
    : [...FILLER_WORDS.en, ...FILLER_WORDS.zh];
  const custom = normalizeFillerList(trSession.customFillers).fillers;
  return [...base, ...custom];
}

// Locked-track policy mirrors the CLI transcript-clean applier: locked-track
// clips drop out of the PLANNING model (no cuts planned there, no ripple
// through them). Delete-selection REFUSES locked selections instead - its
// range is index-based on the full model, so a locked clip inside the
// selection would be cut (the multicam-apply refusal precedent governs).
function trPlanModel(model) {
  const lockedIds = new Set();
  for (const tr of state.project.tracks) {
    if (tr.locked) for (const c of tr.clips) lockedIds.add(c.id);
  }
  if (!lockedIds.size) return model;
  return {
    words: model.words.filter(w => w.clipId == null || !lockedIds.has(w.clipId)),
    clips: model.clips.filter(c => !lockedIds.has(c.clipId)),
    warnings: [...(model.warnings || [])]
  };
}

function trComputeDetections() {
  const model = trSession.model;
  const fillers = trFillerList();
  trSession.detections = (model && model.words.length && fillers.length)
    ? findFillerWords(trPlanModel(model), { fillers, opts: { minPauseSec: TR_MIN_PAUSE_SEC } })
    : [];
}

// word index -> 'filler' | 'pause' for the highlight toggle. Lexical
// detections (confidence 1) paint every word they cover; pause detections
// (confidence 0) BRACKET a gap, so they mark the word before it.
function trMarkMap() {
  const marks = new Map();
  if (!trSession.highlight) return marks;
  for (const d of trSession.detections) {
    if (Number(d.confidence) > 0) {
      for (let i = d.from; i <= d.to; i++) marks.set(i, 'filler');
    } else {
      marks.set(d.from, 'pause');
    }
  }
  return marks;
}

function trRenderChips() {
  const flow = $('tr-flow');
  const canvas = $('tr-canvas');
  const win = $('tr-window');
  if (!flow || !canvas || !win) return;
  const words = (trSession.model && trSession.model.words) || [];
  const w = computeChipWindow(words.length, {
    pxPerWord: trSession.pxPerWord > 0 ? trSession.pxPerWord : undefined,
    viewportHeight: flow.clientHeight > 0 ? flow.clientHeight : undefined,
    scrollTop: flow.scrollTop,
    overscanWords: TR_OVERSCAN_WORDS
  });
  canvas.style.height = Math.max(0, w.totalHeight) + 'px';
  win.style.top = w.offsetTop + 'px';
  win.textContent = '';
  if (w.to < w.from) return;
  const marks = trMarkMap();
  const sel = trSession.selection;
  const frag = document.createDocumentFragment();
  for (let i = w.from; i <= w.to; i++) {
    const word = words[i];
    if (!word) continue;
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'tr-chip';
    el.dataset.i = String(i);
    el.textContent = word.word;
    const mark = marks.get(i);
    if (mark === 'filler') { el.classList.add('filler'); el.title = t('transcript.chip.filler'); }
    else if (mark === 'pause') { el.classList.add('pause'); el.title = t('transcript.chip.pause'); }
    // Sprint 42: cue-scoped transcript-search hits paint as a third highlight
    // (the search Set holds sorted-cue positions = word.cueIndex semantics)
    const search = trSession.search;
    if (search && search.cueIndexes.has(word.cueIndex)) el.classList.add('search-hit');
    if (word.clipId == null) {
      // orphan word (its midpoint lies outside every clip): visually marked,
      // deleting it is a documented no-op with a toast
      el.classList.add('orphan');
      el.title = t('transcript.chip.orphan');
    }
    if (sel && i >= sel.from && i <= sel.to) el.classList.add('selected');
    frag.appendChild(el);
  }
  win.appendChild(frag);
  // measure: feed the average chip footprint (px per word, wrapping included)
  // back into the next window pass (EMA so one ragged window cannot jerk it)
  const n = w.to - w.from + 1;
  const h = win.offsetHeight;
  if (n > 0 && h > 0) {
    const sample = h / n;
    trSession.pxPerWord = trSession.pxPerWord > 0
      ? trSession.pxPerWord * 0.65 + sample * 0.35
      : sample;
  }
}

// Drag updates toggle classes on the live chips instead of rebuilding the
// window DOM under the pointer (rebuilding would retarget mouseover).
function trSyncSelectionClasses() {
  const win = $('tr-window');
  if (!win) return;
  const sel = trSession.selection;
  for (const el of win.querySelectorAll('.tr-chip')) {
    const i = Number(el.dataset.i);
    el.classList.toggle('selected', !!sel && i >= sel.from && i <= sel.to);
  }
}

function trUpdateSelInfo() {
  const info = $('tr-selinfo');
  const del = $('tr-delete');
  const sel = trSession.selection;
  const n = sel ? sel.to - sel.from + 1 : 0;
  if (info) {
    info.textContent = !sel ? t('transcript.selinfo.none')
      : n === 1 ? t('transcript.selinfo.one')
      : t('transcript.selinfo.many', { n });
  }
  if (del) del.disabled = !sel;
}

function trRender() {
  const model = trSession.model;
  const words = (model && model.words) || [];
  const stats = $('tr-stats');
  const empty = $('tr-empty');
  const canvas = $('tr-canvas');
  if (stats) {
    const s = summarizeTranscript(model, trSession.detections);
    let txt = t('transcript.stats', { words: s.wordCount, cues: s.cueCount, clips: s.clipCount });
    if (s.fillerCount) txt += t('transcript.fillers', { n: s.fillerCount });
    stats.textContent = txt;
  }
  const hasWords = words.length > 0;
  if (empty) empty.classList.toggle('hidden', hasWords);
  if (canvas) canvas.classList.toggle('hidden', !hasWords);
  trRenderChips();
  trUpdateSelInfo();
}

function openTranscript() {
  trSession.open = true;
  trRefresh();
  $('transcript-modal').classList.remove('hidden');
}

function closeTranscript() {
  trSession.open = false;
  trSession.dragging = false;
  $('transcript-modal').classList.add('hidden');
}

// Rebuild the model + detections from the CURRENT project and re-render.
// Called on open, on every store 'change' while open (undo/redo included) and
// after a successful transcript edit.
function trRefresh() {
  trSession.model = buildTranscriptModel(state.project);
  trComputeDetections();
  const words = trSession.model.words;
  if (trSession.selection) {
    trSession.selection = clampSelectionRange(trSession.selection.from, trSession.selection.to, words.length);
    if (!trSession.selection) trSession.anchor = null;
  }
  if (trSession.anchor != null && (trSession.anchor < 0 || trSession.anchor >= words.length)) {
    trSession.anchor = null;
  }
  trRender();
}

// "✂ Delete selection": selection -> deleteWordRange -> store
// applyTranscriptPlan (ONE history step + ripple shifts). Orphan-only
// selections are a documented no-op with a toast; locked selections refuse.
function trDeleteSelection() {
  const sel = trSession.selection;
  const model = trSession.model;
  if (!sel || !model || !model.words.length) return;
  const words = model.words;
  const lockedIds = new Set();
  for (const tr of state.project.tracks) {
    if (tr.locked) for (const c of tr.clips) lockedIds.add(c.id);
  }
  let hasClip = false;
  for (let i = sel.from; i <= sel.to; i++) {
    const w = words[i];
    if (!w) continue;
    if (w.clipId != null && lockedIds.has(w.clipId)) {
      toast(t('tr.toast.locked'), 'warn');
      return;
    }
    if (w.clipId != null) hasClip = true;
  }
  if (!hasClip) { toast(t('tr.toast.orphan'), 'info'); return; }
  const plan = deleteWordRange(model, sel);
  if (!plan.cutCount || !(plan.removedSec > 0)) {
    toast(t('tr.toast.nocuts'), 'warn');
    return;
  }
  const removedClipIds = planRemovedClipIds(model, plan);
  let res;
  try {
    res = applyTranscriptPlan({ ops: plan.ops, shifts: plan.shifts, removedClipIds });
  } catch (e) {
    toast(t('tr.toast.failed', { message: String((e && e.message) || e) }), 'bad', 5200);
    return;
  }
  if (!res) { toast(t('tr.toast.nocuts'), 'warn'); return; }
  trSession.selection = null;
  trSession.anchor = null;
  toast(t('tr.toast.deleted', { sec: fmtDur(plan.removedSec) }), 'good', 4600);
  for (const w of plan.warnings.slice(0, 3)) toast(w, 'warn', 5200);
  trRefresh(); // the store's emit('change') already refreshed once; this drops
               // the stale selection + re-measures for the new document
}

// "🧹 Clean fillers": findFillerWords + planFillerCuts (locked-track clips
// drop out of the planning model - CLI transcript-clean parity) -> store
// applyTranscriptPlan (ONE history step).
function trCleanFillers() {
  const model = trSession.model;
  if (!model || !model.words.length) { toast(t('tr.toast.empty'), 'warn'); return; }
  const fillers = trFillerList();
  if (!fillers.length) { toast(t('tr.toast.nofillers'), 'warn'); return; }
  const planModel = trPlanModel(model);
  const plan = planFillerCuts(planModel, fillers, { minPauseSec: TR_MIN_PAUSE_SEC });
  if (!plan.cutCount || !(plan.removedSec > 0)) {
    toast(t('tr.toast.nofillercuts'), 'info');
    return;
  }
  const removedClipIds = planRemovedClipIds(planModel, plan);
  let res;
  try {
    res = applyTranscriptPlan({ ops: plan.ops, shifts: plan.shifts, removedClipIds });
  } catch (e) {
    toast(t('tr.toast.failed', { message: String((e && e.message) || e) }), 'bad', 5200);
    return;
  }
  if (!res) { toast(t('tr.toast.nofillercuts'), 'info'); return; }
  const cuts = Number(plan.cutCount) || 0;
  toast(cuts === 1
    ? t('tr.toast.clean.one', { sec: fmtDur(plan.removedSec) })
    : t('tr.toast.clean.many', { cuts, sec: fmtDur(plan.removedSec) }), 'good', 4600);
  for (const w of plan.warnings.slice(0, 3)) toast(w, 'warn', 5200);
  trSession.selection = null;
  trSession.anchor = null;
  trRefresh();
}

// ---------- Sprint 55B (task-98): BATCH FROM DATA GUI ----------
// The GUI half of the S55-A Batch-from-data engine (batch.js): the "📊 Batch
// from data" toolbar button turns ONE CSV/spreadsheet export into N variations
// of the selected template/recipe and queues one render job per row. Research
// N35: GenBatch/FluxNote "spreadsheet as a database" + BatchEdits "apply one
// style to all, per-row values" - one CSV row = one variation, and the
// EXISTING template/recipe appliers do the actual per-row work.
//
// HOUSE PLACEMENT (documented): the toolbar button sits export-adjacent,
// right after 📦 Publish pack (it is the batch twin of 📦 Publish pack /
// ⬆ Export - the batch-render family). The dialog #batch-modal follows
// #publishpack-modal in index.html on the S31-B/S37-B precedent: two-pane
// grid (source + mapping left, preview + warnings + output right), JS-built
// chips/rows, live recompute, modal-actions with Cancel + the queue button.
//
// CSV INPUT (house file-read pattern): 📂 Browse rides
// window.api.openProjectDialog + window.api.readProject - the S12-B
// word-timings precedent (the media dialog filters non-media extensions out;
// the project picker carries the All-Files escape hatch a CSV needs, and
// readProject is the app's plain text-read IPC). The paste textarea is the
// single source of truth; browsing fills it. Every recompute runs the engine
// (parseCsv -> buildBatchSpec -> previewVariations) so headers/warnings/
// variations stay live.
//
// QUEUE INTEGRATION CHOICE (documented): the S53-B funnel enqueueQueueJobs(),
// NOT the raw S8 enqueueExports. S53-B established that EVERY app-side
// enqueue rides the funnel (priority + dependsOn meta, the serial gate, the
// cycle contract - see the S53-B header above), and the closest precedents
// (exportAllShorts, queuePublishPack) both ride it. The funnel is
// template/recipe-agnostic: it takes exactly the S8 { label, path, settings }
// shape variationQueueSpec produces, plus the optional per-job project
// snapshot - which is what a batch row needs: one job per row, the timeline
// untouched, the S24-B/S32-B per-job-snapshot pattern.
//
// PER-ROW APPLICATION (deliverable 3 - the engine's contract): the GUI FEEDS
// variation.params to the EXISTING appliers, never replaces them:
//   - template kind: buildTemplate(tpl.id, variation.params) -> plan (the
//     SAME applier call as the one-off Templates dialog), then the plan rides
//     the row snapshot: card clips go drawCard -> saveCard -> importMedia ->
//     clip-on-track (the house card pipeline; outro lands at the timeline
//     end - the batch twin of the Templates dialog's at-end convention),
//     overlay clips patch clip.title of the footage under the window (the
//     two-phase lower-third precedent; the split is reproduced
//     snapshot-locally by batchSplitSnapshotClip because store.splitClipAt
//     pushes history and resolves tracks against the LIVE project).
//   - recipe kind: executeRecipe(projectApi, rowRecipe) (recipes.js) with a
//     projectApi whose run('props', { scope: 'all', ...params }) fans the
//     coerced patch out to every unlocked clip - the CLI's props scope:"all"
//     semantics (buildPropsPatch field map) mirrored onto the snapshot. Ops
//     the GUI batch cannot run are announced ONCE per batch (the recipe's
//     non-props steps do not replay per row - the per-row work IS the props
//     patch, the BatchEdits pattern).
//   - Output: one variation -> one queue job via variationQueueSpec +
//     spec.project = the per-row snapshot (exporter.js renders job.project
//     exactly like any other job).

let bsSourceId = null;    // 'tpl:<id>' | 'rec:<id>' - the selected source
let bsMapping = {};       // { paramField: csvColumn } (''/absent = ignored)
let bsLastSpec = null;    // last buildBatchSpec result (session + dev hook)
let bsQueueing = false;   // the queueBatch in-flight guard (house pattern)

// The S16 selector surface: TEMPLATE_CATALOG entries + the built-in recipes.
// Template labels ride the dataLabel registry like every other template
// surface; recipe names are the records' own product strings (the recipe
// data module stays i18n-free like presets/templates/covers/sfx).
function bsSources() {
  const out = [];
  for (const t of TEMPLATE_CATALOG) {
    out.push({
      id: 'tpl:' + t.id, kind: 'template', template: t,
      label: dataLabel('template', t.id, 'name', t.name),
      note: dataLabel('template', t.id, 'description', t.description)
    });
  }
  for (const [rid, r] of Object.entries(BUILTIN_RECIPES)) {
    out.push({ id: 'rec:' + rid, kind: 'recipe', recipe: r, label: r.name, note: r.description || '' });
  }
  return out;
}

function bsCurrentSource() {
  return bsSources().find(s => s.id === bsSourceId) || null;
}

// The mapping field registry rides the engine's own mirror (template build()
// opt keys / recipe props-patch keys) - the GUI never invents a field list.
function bsMappingFields() {
  const s = bsCurrentSource();
  if (!s) return [];
  return s.kind === 'template' ? BATCH_TEMPLATE_FIELDS.slice() : Object.keys(BATCH_RECIPE_PATCH_FIELDS);
}

function bsCsvText() {
  const el = $('bt-csv');
  return el ? String(el.value || '') : '';
}

// The mapping object the engine consumes: empty picks drop out (the engine's
// "empty cell -> applier default" stance lives per-row in buildBatchSpec).
function bsMappingObj() {
  const m = {};
  for (const [k, v] of Object.entries(bsMapping)) {
    if (typeof v === 'string' && v.trim()) m[k] = v;
  }
  return m;
}

// AUTO-MAP (documented): when the detected headers change, an UNMAPPED field
// picks the header matching its name case-insensitively; a valid user pick is
// never overwritten.
function bsAutoMapHeaders(headers) {
  if (!headers.length) return;
  const lower = new Map(headers.map(h => [h.toLowerCase(), h]));
  let changed = false;
  for (const field of bsMappingFields()) {
    const cur = bsMapping[field];
    if (cur && headers.includes(cur)) continue;
    const hit = lower.get(field.toLowerCase());
    if (hit) { bsMapping[field] = hit; changed = true; }
  }
  if (changed) renderBatchMapping();
}

function renderBatchSourceChips() {
  const host = $('bt-source-chips');
  if (!host) return;
  host.innerHTML = '';
  for (const s of bsSources()) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'style-chip' + (bsSourceId === s.id ? ' active' : '');
    const label = document.createElement('span');
    label.textContent = s.label;
    b.appendChild(label);
    b.addEventListener('click', () => {
      if (bsSourceId === s.id) return;
      bsSourceId = s.id;
      // the field registries are disjoint per kind (template build opts vs
      // recipe patch keys): a source switch starts a fresh mapping + auto-
      // match for the new source (documented).
      bsMapping = {};
      renderBatchSourceChips();
      renderBatchSourceNote();
      renderBatchMapping();
      bsRecompute();
    });
    host.appendChild(b);
  }
}

function renderBatchSourceNote() {
  const el = $('bt-source-note');
  if (!el) return;
  const s = bsCurrentSource();
  el.textContent = s ? s.note : '';
}

// One row per mapping field: label + a select over the detected CSV headers.
// The selects are runtime-built (the pp-preset-chips/renderTplList precedent);
// picks survive a re-render while the column still exists.
function renderBatchMapping() {
  const host = $('bt-mapping');
  if (!host) return;
  host.innerHTML = '';
  const headers = parseCsv(bsCsvText()).headers;
  for (const field of bsMappingFields()) {
    const row = document.createElement('div');
    row.className = 'bt-map-row';
    const label = document.createElement('label');
    label.className = 'bt-map-label';
    label.textContent = field;
    const sel = document.createElement('select');
    sel.className = 'bt-map-select';
    sel.setAttribute('aria-label', t('batch.map.field.aria', { field }));
    const ignore = document.createElement('option');
    ignore.value = '';
    ignore.textContent = t('batch.map.ignore');
    sel.appendChild(ignore);
    for (const h of headers) {
      const o = document.createElement('option');
      o.value = h;
      o.textContent = h;
      sel.appendChild(o);
    }
    const cur = bsMapping[field];
    if (cur && headers.includes(cur)) sel.value = cur;
    sel.addEventListener('change', () => {
      bsMapping[field] = sel.value;
      bsRecompute();
    });
    row.append(label, sel);
    host.appendChild(row);
  }
}

function renderBatchWarnings(warnings) {
  const el = $('bt-warnings');
  if (!el) return;
  el.innerHTML = '';
  const list = Array.isArray(warnings) ? warnings : [];
  if (!list.length) return;
  const head = document.createElement('b');
  head.textContent = t('batch.warnings.head');
  el.appendChild(head);
  for (const w of list) {
    const line = document.createElement('div');
    line.textContent = t('batch.warnline', { w });
    el.appendChild(line);
  }
}

// The first-N preview: row badge + CSV line reference + the row's fields and
// the mapped params the appliers will receive (previewVariations copies -
// the preview can never touch the spec).
function renderBatchPreview() {
  const host = $('bt-preview');
  if (!host) return;
  host.innerHTML = '';
  const nEl = $('bt-preview-n');
  let n = nEl ? parseInt(nEl.value, 10) : 5;
  if (!Number.isFinite(n) || n < 1) n = 5;
  const rows = previewVariations(bsLastSpec, n);
  if (!rows.length) {
    const empty = document.createElement('div');
    empty.className = 'bt-preview-empty';
    empty.textContent = t('batch.preview.empty');
    host.appendChild(empty);
    return;
  }
  for (const v of rows) {
    const row = document.createElement('div');
    row.className = 'bt-preview-row';
    row.setAttribute('role', 'listitem');
    const badge = document.createElement('span');
    badge.className = 'bt-preview-order';
    badge.textContent = String(v.rowIndex + 1);
    const main = document.createElement('div');
    main.className = 'bt-preview-main';
    const lineRef = document.createElement('div');
    lineRef.className = 'bt-preview-line';
    lineRef.textContent = t('batch.preview.row', { n: v.rowIndex + 1, line: v.line });
    const fields = document.createElement('div');
    fields.className = 'bt-preview-chips';
    const fieldKeys = Object.keys(v.fields || {});
    if (!fieldKeys.length) {
      const dash = document.createElement('span');
      dash.className = 'bt-preview-chip';
      dash.textContent = '—';
      fields.appendChild(dash);
    }
    for (const k of fieldKeys) {
      const chip = document.createElement('span');
      chip.className = 'bt-preview-chip';
      const raw = String((v.fields || {})[k] == null ? '' : v.fields[k]);
      chip.textContent = `${k}=${raw.length > 28 ? raw.slice(0, 28) + '…' : raw}`;
      fields.appendChild(chip);
    }
    const params = document.createElement('div');
    params.className = 'bt-preview-chips';
    const pk = Object.keys(v.params || {});
    if (!pk.length) {
      const none = document.createElement('span');
      none.className = 'bt-preview-chip bt-preview-param-none';
      none.textContent = t('batch.preview.noparams');
      params.appendChild(none);
    }
    for (const k of pk) {
      const chip = document.createElement('span');
      chip.className = 'bt-preview-chip bt-preview-param';
      let shown;
      try { shown = JSON.stringify(v.params[k]); } catch (e) { shown = String(v.params[k]); }
      chip.textContent = `${k}=${shown && shown.length > 28 ? shown.slice(0, 28) + '…' : shown}`;
      params.appendChild(chip);
    }
    main.append(lineRef, fields, params);
    row.append(badge, main);
    host.appendChild(row);
  }
}

function renderBatchNameFieldOptions(headers) {
  const sel = $('bt-namefield');
  if (!sel) return;
  const cur = sel.value;
  sel.innerHTML = '';
  const o0 = document.createElement('option');
  o0.value = '';
  o0.textContent = t('batch.namefield.rownum');
  sel.appendChild(o0);
  for (const h of headers) {
    const o = document.createElement('option');
    o.value = h;
    o.textContent = h;
    sel.appendChild(o);
  }
  if (cur && headers.includes(cur)) sel.value = cur;
}

function renderBatchOutputHint() {
  const el = $('bt-output');
  if (!el) return;
  const dir = ppPickedDir();
  const n = bsLastSpec ? bsLastSpec.variations.length : 0;
  el.textContent = (dir ? t('batch.output.dir', { dir }) : t('batch.output.ask'))
    + (n ? ` (${n})` : '');
}

// The live recompute: parse the CSV -> auto-map -> buildBatchSpec (the
// engine's refusal/warning policies surface verbatim) -> preview + warnings
// + queue-button state.
function bsRecompute() {
  const src = bsCurrentSource();
  const parsed = parseCsv(bsCsvText());
  const meta = $('bt-csvmeta');
  if (meta) {
    meta.textContent = parsed.headers.length
      ? t('batch.csv.meta', { h: parsed.headers.length, r: parsed.rows.length })
      : t('batch.csv.empty');
  }
  bsAutoMapHeaders(parsed.headers);
  renderBatchNameFieldOptions(parsed.headers);
  // The source feeds buildBatchSpec as its object form (template entry /
  // recipe record) - batchSourceKind resolves both.
  bsLastSpec = src
    ? buildBatchSpec(src.kind === 'template' ? src.template : src.recipe, parsed, bsMappingObj())
    : { variations: [], warnings: [] };
  renderBatchWarnings(bsLastSpec.warnings);
  renderBatchPreview();
  const q = $('bt-queue');
  if (q) q.disabled = !bsLastSpec.variations.length;
  renderBatchOutputHint();
}

// 📂 Browse: the house file-read pattern (S12-B word-timings precedent) -
// the project picker (All-Files escape hatch) + the text-read IPC. A cancel
// keeps the paste box as the source of truth; a read failure is a toast.
async function batchBrowseCsv() {
  let p = null;
  try { p = await window.api.openProjectDialog(); } catch (e) { p = null; }
  if (!p) return;
  try {
    const text = await window.api.readProject(p);
    $('bt-csv').value = typeof text === 'string' ? text : '';
    bsRecompute();
  } catch (e) {
    toast(t('batch.readfail'), 'warn', 4600);
  }
}

// ---------- per-row snapshot application (deliverable 3) ----------
// The queue renders job.project snapshots (the S24-B/S32-B mechanism), so
// every row gets its OWN view of the project with the variation applied -
// the live timeline stays untouched. Clips are cloned per snapshot (a
// mid-render library change can never corrupt an in-flight job, the 24B
// contract) including the nested title/chroma/color/keyframes models.
function batchCloneClip(c) {
  const out = { ...c, transform: { ...(c.transform || { x: 0, y: 0, scale: 1, rotation: 0 }) } };
  out.title = c.title ? { ...c.title } : c.title;
  if (c.chroma && typeof c.chroma === 'object') {
    out.chroma = { ...c.chroma, bg: c.chroma.bg ? { ...c.chroma.bg } : c.chroma.bg };
  }
  if (c.color && typeof c.color === 'object') {
    out.color = { ...c.color, lut: (c.color.lut && typeof c.color.lut === 'object') ? { ...c.color.lut } : c.color.lut };
  }
  if (Array.isArray(c.keyframes)) out.keyframes = c.keyframes.map(k => ({ ...k }));
  return out;
}

function batchBaseSnapshot() {
  const p = state.project;
  return {
    ...p,
    media: Array.isArray(p.media) ? p.media.slice() : [],
    tracks: (Array.isArray(p.tracks) ? p.tracks : []).map(tr => ({
      ...tr,
      clips: (Array.isArray(tr.clips) ? tr.clips : []).map(batchCloneClip)
    })),
    subtitles: Array.isArray(p.subtitles) ? p.subtitles.slice() : []
  };
}

// Snapshot-local twin of store.splitClipAt's geometry: the live split pushes
// history and resolves the track against state.project, so the batch
// reproduces the cut on a detached track (same halves, same detached
// transform/title/chroma/color copies, same task-24 keyframe remap).
function batchSplitSnapshotClip(track, clip, t) {
  const local = (t - clip.start) * clip.speed;
  if (local <= 0.05 || local >= clip.duration * clip.speed - 0.05) return null;
  const idx = track.clips.indexOf(clip);
  if (idx < 0) return null;
  // The LEFT half keeps its object (the snapshot clones are already detached
  // from the live project - the store's copy dance is unnecessary here).
  const b = {
    ...clip, id: uid(),
    start: t,
    inPoint: clip.inPoint + local,
    duration: clip.duration - (t - clip.start),
    transform: { ...clip.transform },
    title: clip.title ? { ...clip.title } : clip.title,
    transition: null
  };
  if (clip.chroma && typeof clip.chroma === 'object') {
    a.chroma = { ...clip.chroma, bg: clip.chroma.bg ? { ...clip.chroma.bg } : clip.chroma.bg };
    b.chroma = { ...clip.chroma, bg: clip.chroma.bg ? { ...clip.chroma.bg } : clip.chroma.bg };
  }
  if (clip.color && typeof clip.color === 'object') {
    const cc = (c) => ({ ...c, lut: (c.lut && typeof c.lut === 'object') ? { ...c.lut } : c.lut });
    a.color = cc(clip.color);
    b.color = cc(clip.color);
  }
  if (Array.isArray(clip.keyframes)) {
    // task-24 keyframe remap: timeline-relative split point, keys at/after
    // the boundary move to the right half shifted by -splitLocal.
    const splitLocal = t - clip.start;
    a.keyframes = clip.keyframes.filter(k => k.t < splitLocal).map(k => ({ ...k }));
    b.keyframes = clip.keyframes.filter(k => k.t >= splitLocal).map(k => ({ ...k, t: k.t - splitLocal }));
  }
  track.clips.splice(idx + 1, 0, b);
  return b;
}

// The overlay-template batch applier: the two-phase lower-third precedent
// (split the underlying clip so each phase owns its own clip, then
// Object.assign(clip.title, titlePatch)) reproduced on the snapshot. The
// footage target is the clip covering the overlay window's start on the
// first unlocked video track (the one-off applier keys off the playhead; the
// batch window is plan-driven). Returns { ok } - false = no footage under
// the window (the caller surfaces a per-row warning).
function batchApplyOverlayPlan(snapshot, plan) {
  const overlayClips = (Array.isArray(plan.clips) ? plan.clips : []).filter(c => c && c.mediaKind === 'overlay');
  if (!overlayClips.length) return { ok: true };
  const track = (Array.isArray(snapshot.tracks) ? snapshot.tracks : []).find(tr => tr && tr.kind === 'video' && !tr.locked);
  if (!track) return { ok: false };
  const winStart = Number(overlayClips[0].start) || 0;
  const last = overlayClips[overlayClips.length - 1];
  const winEnd = (Number(last.start) || 0) + (Number(last.duration) || 0);
  let target = getClipAt(track, winStart + 0.05);
  if (!target) return { ok: false };
  // the footage may begin UNDER the window start: split so the lower third
  // only owns its own slot (the sponsor-block precedent).
  if (target.start < winStart - 0.05) {
    const second = batchSplitSnapshotClip(track, target, winStart);
    if (second) target = second;
  }
  // phase pieces: split at every phase boundary strictly inside the piece.
  const pieces = [];
  let cur = target;
  for (let i = 0; i < overlayClips.length; i++) {
    pieces.push(cur);
    if (i + 1 < overlayClips.length) {
      const b = Number(overlayClips[i + 1].start) || 0;
      const end = clipEnd(cur);
      if (b > cur.start + 0.05 && b < end - 0.05) {
        const second = batchSplitSnapshotClip(track, cur, b);
        if (second) cur = second;
      }
    }
  }
  // trim the tail past the window so the overlay does not outlive its slot.
  const lastPiece = pieces[pieces.length - 1];
  if (lastPiece && winEnd < clipEnd(lastPiece) - 0.05) {
    batchSplitSnapshotClip(track, lastPiece, winEnd);
    indexClips();
  }
  for (let i = 0; i < overlayClips.length; i++) {
    const piece = pieces[i];
    if (piece && piece.title && typeof piece.title === 'object') {
      Object.assign(piece.title, overlayClips[i].titlePatch || {});
    }
  }
  reconcileTrack(track);
  return { ok: true };
}

// Template-kind row: variation.params IS the opts shape buildTemplate
// accepts (the engine's mirror of the templates.js build() contract) - the
// SAME applier call as the one-off Templates dialog, applied to the snapshot.
// Card clips ride the house card pipeline (drawCard -> saveCard ->
// importMedia -> clip-on-track); the outro lands at the timeline end (the
// batch twin of the Templates dialog's at-end convention).
async function batchApplyTemplateRow(tpl, variation, snapshot) {
  const n = variation.rowIndex + 1;
  const plan = buildTemplate(tpl.id, variation.params);
  const warnings = (plan && Array.isArray(plan.warnings)) ? plan.warnings.slice() : [];
  if (!plan || !Array.isArray(plan.clips) || !plan.clips.length) {
    return { ok: false, warnings: warnings.concat([t('batch.row.noclip', { n })]) };
  }
  const hasOverlay = plan.clips.some(c => c && c.mediaKind === 'overlay');
  for (const item of plan.clips) {
    if (!item || item.mediaKind !== 'card') continue;
    const at = tpl.id === 'outro' ? timelineDuration() : Math.max(0, Number(item.start) || 0);
    const track = (Array.isArray(snapshot.tracks) ? snapshot.tracks : []).find(tr => tr && tr.kind === 'video' && !tr.locked);
    if (!track) return { ok: false, warnings: warnings.concat([t('batch.overlay.nofound', { n })]) };
    try {
      const dataUrl = drawCard(item.cardOpts);
      const p = await window.api.saveCard(dataUrl, cardFileName(item.cardOpts.title));
      const [media] = await importMedia([p]);
      const norm = (s) => String(s || '').replace(/[\\/]+/g, '/').toLowerCase();
      // importMedia dedupes by path: a repeated card file is already in the
      // library, so the entry resolves through the live bin either way.
      const entry = media || (Array.isArray(state.project.media) ? state.project.media : [])
        .find(m => m && norm(m.path) === norm(p));
      if (!entry) return { ok: false, warnings: warnings.concat([t('batch.card.importfail', { n })]) };
      // importMedia added the card to the LIVE library AFTER this row's
      // snapshot sliced its media array - the snapshot needs the entry too
      // (the exporter resolves the clip's mediaId against job.project.media;
      // the array is the snapshot's own copy, the live bin never sees it).
      if (!snapshot.media.some(m => m && m.id === entry.id)) snapshot.media.push(entry);
      const clip = makeClip(entry, at);
      clip.duration = Math.max(0.5, Number(item.duration) || 3);
      clip.fadeIn = 0.25;
      clip.fadeOut = 0.25;
      track.clips.push(clip);
      reconcileTrack(track);
    } catch (e) {
      return { ok: false, warnings: warnings.concat([t('batch.card.createfail', { n, message: (e && e.message) || String(e) })]) };
    }
  }
  if (hasOverlay) {
    const res = batchApplyOverlayPlan(snapshot, plan);
    if (!res.ok) warnings.push(t('batch.overlay.nofound', { n }));
  }
  return { ok: true, warnings };
}

// The recipe-kind props fan-out: the GUI's props scope:"all" on a DETACHED
// snapshot. Mirrors the CLI's buildPropsPatch field map (cli/cli.mjs: the
// engine's kebab-case patch keys -> store clip fields) + recipePropsStep's
// locked-track skip. Values arrive coerced by the S55-A engine (number/
// integer/boolean/enum/pattern mirrors of OP_SPECS.props).
function batchPropsFanout(snapshot, args) {
  const warnings = [];
  const patch = [];
  const num = (v) => Number(v);
  if (args.speed !== undefined) { const v = num(args.speed); if (Number.isFinite(v) && v > 0) patch.push(['speed', v]); }
  if (args.volume !== undefined) patch.push(['volume', num(args.volume)]);
  if (args.opacity !== undefined) patch.push(['opacity', num(args.opacity)]);
  if (args['fade-in'] !== undefined) patch.push(['fadeIn', num(args['fade-in'])]);
  if (args['fade-out'] !== undefined) patch.push(['fadeOut', num(args['fade-out'])]);
  if (args.scale !== undefined) patch.push(['transform.scale', num(args.scale)]);
  if (args.rotation !== undefined) patch.push(['transform.rotation', num(args.rotation)]);
  if (args.x !== undefined) patch.push(['transform.x', num(args.x)]);
  if (args.y !== undefined) patch.push(['transform.y', num(args.y)]);
  if (args.muted !== undefined) patch.push(['muted', !!args.muted]);
  const titlePatch = {};
  if (args.title !== undefined) titlePatch.text = String(args.title);
  if (args['title-on'] !== undefined) titlePatch.on = !!args['title-on'];
  if (args['title-size'] !== undefined) titlePatch.size = num(args['title-size']);
  if (Object.keys(titlePatch).length) patch.push(['title', titlePatch]);
  const chromaPatch = {};
  if (args['chroma-on'] !== undefined) chromaPatch.on = !!args['chroma-on'];
  if (args['chroma-color'] !== undefined) chromaPatch.color = String(args['chroma-color']);
  if (args['chroma-similarity'] !== undefined) chromaPatch.similarity = num(args['chroma-similarity']);
  if (args['chroma-blend'] !== undefined) chromaPatch.blend = num(args['chroma-blend']);
  const bgPatch = {};
  let bgMediaRef = null;
  if (args['chroma-bg-media'] !== undefined) {
    bgMediaRef = String(args['chroma-bg-media']);
    if (bgMediaRef === 'none' || bgMediaRef === '') { bgPatch.type = 'none'; bgPatch.mediaId = null; }
  }
  if (args['chroma-bg-color'] !== undefined) { bgPatch.type = 'color'; bgPatch.color = String(args['chroma-bg-color']); }
  if (bgMediaRef !== null && bgMediaRef !== 'none' && bgMediaRef !== '') {
    // the CLI resolves the bg media inside the project lock; the snapshot
    // resolves it against its own media list by id or name (unresolved =
    // warning, the row still renders).
    const media = (Array.isArray(snapshot.media) ? snapshot.media : [])
      .find(m => m && (m.id === bgMediaRef || m.name === bgMediaRef));
    if (media) { bgPatch.type = 'image'; bgPatch.mediaId = media.id; }
    else warnings.push(t('batch.props.bgmedia.missing', { ref: bgMediaRef }));
  }
  if (Object.keys(bgPatch).length) chromaPatch.bg = bgPatch;
  if (Object.keys(chromaPatch).length) patch.push(['chroma', chromaPatch]);
  const fit = args.fit !== undefined ? String(args.fit) : null;
  let applied = 0;
  for (const track of (Array.isArray(snapshot.tracks) ? snapshot.tracks : [])) {
    if (!track) continue;
    if (track.locked) {
      if (Array.isArray(track.clips) && track.clips.length) {
        warnings.push(t('batch.props.lockedtrack', { name: track.name || '' }));
      }
      continue;
    }
    for (const clip of (Array.isArray(track.clips) ? track.clips : [])) {
      if (fit && FIT_IDS.includes(fit)) clip.fit = fit;
      for (const [field, value] of patch) {
        if (field.startsWith('transform.')) {
          if (!clip.transform || typeof clip.transform !== 'object') clip.transform = { x: 0, y: 0, scale: 1, rotation: 0 };
          clip.transform[field.slice(10)] = value;
        } else if (field === 'title') {
          if (!clip.title || typeof clip.title !== 'object') clip.title = { on: false, text: '', x: 960, y: 540, size: 64, color: '#ffffff' };
          Object.assign(clip.title, value);
        } else if (field === 'chroma') {
          if (!clip.chroma || typeof clip.chroma !== 'object') {
            clip.chroma = { on: false, color: '#00ff00', similarity: 0.3, blend: 0.1, bg: { type: 'none', color: '#000000', mediaId: null } };
          }
          for (const [k, v] of Object.entries(value)) {
            if (k === 'bg' && v && typeof v === 'object') {
              if (!clip.chroma.bg || typeof clip.chroma.bg !== 'object') clip.chroma.bg = { type: 'none', color: '#000000', mediaId: null };
              Object.assign(clip.chroma.bg, v);
            } else {
              clip.chroma[k] = v;
            }
          }
        } else {
          clip[field] = value;
        }
      }
      applied++;
    }
  }
  if (!applied) warnings.push(t('batch.props.noclips'));
  return { applied, warnings };
}

// Recipe-kind row: THE applier contract from the engine header - the GUI
// feeds each patch through the EXISTING recipe applier:
// executeRecipe(projectApi, recipe) with a projectApi whose run('props',
// { scope: 'all', ...patch }) applies it (the BatchEdits "apply one style to
// all, per-row values" pattern). The row recipe merges the coerced patch into
// the recipe's first props step (synthesized when the recipe carries none);
// ops the GUI batch cannot run announce themselves once per batch instead of
// failing the row.
async function batchApplyRecipeRow(recipe, snapshot, params) {
  const steps = Array.isArray(recipe.steps) ? recipe.steps.slice() : [];
  const idx = steps.findIndex(s => s && s.op === 'props');
  if (idx >= 0) steps[idx] = { ...steps[idx], args: { ...steps[idx].args, scope: 'all', ...params } };
  else steps.unshift({ op: 'props', args: { scope: 'all', ...params } });
  const rowRecipe = { ...recipe, steps };
  const skippedOps = new Set();
  const projectApi = {
    run: async (op, args) => {
      if (op === 'props') return batchPropsFanout(snapshot, (args && typeof args === 'object') ? args : {});
      skippedOps.add(String(op || '?'));
      return { warnings: [] };
    }
  };
  const res = await executeRecipe(projectApi, rowRecipe);
  const warnings = [];
  const failed = res.failedStep !== null && res.failedStep !== undefined;
  if (failed) {
    const fail = Array.isArray(res.results) ? res.results[res.failedStep] : null;
    warnings.push(t('batch.recipe.stepfail', { op: (fail && fail.op) || '?', message: (fail && fail.error) || '?' }));
  }
  for (const w of (Array.isArray(res.warnings) ? res.warnings : [])) warnings.push(String(w));
  return { ok: !failed, warnings, skippedOps: [...skippedOps] };
}

function openBatch() {
  if (!state.project) return;
  // Same timeline guard as the publish pack: the variations decorate real
  // footage (card/overlay/props patches) - an empty timeline has nothing to
  // vary.
  if (timelineDuration() <= 0) { toast(t('export.empty'), 'warn'); return; }
  if (!bsSourceId || !bsSources().some(s => s.id === bsSourceId)) {
    bsSourceId = 'tpl:' + TEMPLATE_CATALOG[0].id;
  }
  bsMapping = {};
  $('bt-csv').value = '';
  $('bt-basename').value = state.project.name || '';
  renderBatchSourceChips();
  renderBatchSourceNote();
  renderBatchMapping();
  bsRecompute();
  $('batch-modal').classList.remove('hidden');
}

function closeBatch() {
  const m = $('batch-modal');
  if (m) m.classList.add('hidden');
}

// "📊 Queue batch": one variation -> one queue job. The specs ride the S53-B
// funnel (the documented choice at the section header); each job carries its
// own per-row project snapshot (the S24-B/S32-B mechanism - the timeline
// stays untouched).
async function queueBatch() {
  if (bsQueueing || !state.project) return;
  bsQueueing = true;
  try {
    bsRecompute(); // the freshest spec + warnings (the dialog state is live)
    const src = bsCurrentSource();
    const spec = bsLastSpec;
    for (const w of (spec && Array.isArray(spec.warnings) ? spec.warnings : [])) {
      toast(t('batch.warnline', { w }), 'warn', 5200);
    }
    if (!src || !spec || !spec.variations.length) { toast(t('batch.queue.none'), 'warn'); return; }
    // Output dir: the export dialog's picked file dir when present (the
    // startExport route); otherwise the S24 export-all pattern - ask for a
    // file and take its directory. Cancel = nothing queued.
    let dir = ppPickedDir();
    if (!dir) {
      const picked = await window.api.exportDialog('batch.mp4');
      if (!picked) { toast(t('batch.nooutput'), 'warn'); return; }
      const slash = Math.max(picked.lastIndexOf('\\'), picked.lastIndexOf('/'));
      dir = slash >= 0 ? picked.slice(0, slash) : '';
    }
    // Queue-time encode settings (the engine never invents them - the
    // variationQueueSpec opts contract): project geometry + the export
    // dialog's fps/encoder state, high quality (social uploads re-encode,
    // the shorts export-all stance), the project mix riding loudnorm/ducking.
    const fps = fpsForExport();
    const loudnorm = !!(state.project.mix && state.project.mix.loudnorm);
    const ducking = !!(state.project.mix && state.project.mix.ducking);
    const enc = selectedEncoderForExport();
    const settings = {
      width: state.project.width, height: state.project.height, fps,
      quality: 'high', format: 'mp4', loudnorm, ducking,
      encoder: enc ? enc.name : undefined,
      encoderPreset: enc && enc.preset ? enc.preset : undefined
    };
    const baseName = ($('bt-basename') && String($('bt-basename').value).trim()) || state.project.name || 'batch';
    const nameField = $('bt-namefield') ? String($('bt-namefield').value || '') : '';
    await loadMediaToken(); // card media rides /__media/ URLs like the shorts sidecars
    const specs = [];
    const rowFailMsgs = [];
    const planWarns = new Set();   // template clamp warnings repeat per row: once each
    const skippedOps = new Set();  // recipe ops the GUI batch cannot run: once each
    for (const variation of spec.variations) {
      const qSpec = variationQueueSpec(variation, {
        baseName, nameField: nameField || null, format: 'mp4', dir, settings
      });
      if (!qSpec) { rowFailMsgs.push(t('batch.row.skipbad', { n: variation.rowIndex + 1, line: variation.line })); continue; }
      const snapshot = batchBaseSnapshot();
      let res;
      try {
        res = src.kind === 'template'
          ? await batchApplyTemplateRow(src.template, variation, snapshot)
          : await batchApplyRecipeRow(src.recipe, snapshot, variation.params);
      } catch (e) {
        res = { ok: false, warnings: [t('batch.row.fail', { n: variation.rowIndex + 1, line: variation.line, message: (e && e.message) || String(e) })] };
      }
      for (const w of (res && Array.isArray(res.warnings) ? res.warnings : [])) planWarns.add(w);
      if (res && Array.isArray(res.skippedOps)) for (const op of res.skippedOps) skippedOps.add(op);
      if (!res || !res.ok) {
        rowFailMsgs.push(res && res.warnings && res.warnings.length
          ? res.warnings[0]
          : t('batch.row.fail', { n: variation.rowIndex + 1, line: variation.line, message: '?' }));
        continue;
      }
      qSpec.project = snapshot; // the per-row variation rides the job snapshot
      specs.push(qSpec);
    }
    // Surface the collected warnings once: row failures cap at 3 toasts (a
    // huge batch must not spam), plan warnings + skipped ops ride as one
    // toast each.
    for (const m of rowFailMsgs.slice(0, 3)) toast(t('batch.warnline', { w: m }), 'warn', 5600);
    if (rowFailMsgs.length > 3) toast(t('batch.rows.more', { n: rowFailMsgs.length - 3 }), 'warn', 5600);
    for (const w of planWarns) toast(t('batch.warnline', { w }), 'warn', 5200);
    if (skippedOps.size) toast(t('batch.recipe.opsskipped', { ops: [...skippedOps].join(', ') }), 'warn', 6000);
    if (!specs.length) { toast(t('batch.queue.none'), 'bad', 4200); return; }
    enqueueQueueJobs(specs); // Sprint 53B (task-96): the v2 funnel
    closeBatch();
    toast(specs.length === 1 ? t('batch.queue.one') : t('batch.queue.many', { n: specs.length }), 'info', 4200);
    setStatus(t('batch.queue.status', { n: specs.length }));
  } finally {
    bsQueueing = false;
  }
}

function wireBatch() {
  $('btn-batch').addEventListener('click', openBatch);
  $('bt-close').addEventListener('click', closeBatch);
  $('bt-cancel').addEventListener('click', closeBatch);
  $('bt-queue').addEventListener('click', queueBatch);
  $('bt-browse').addEventListener('click', batchBrowseCsv);
  $('bt-csv').addEventListener('input', bsRecompute);
  $('bt-preview-n').addEventListener('input', renderBatchPreview);
}

// ---------- Sprint 57B (task-100): UNATTENDED BATCH RENDER GUI ----------
// The GUI half of the S57-A Unattended Batch Render engine (batchRender.js,
// READ-ONLY): research N36 (phase-7) "queue up dozens of views for the machine
// to process unattended" - the creator hands the app a LIST of renders and
// walks away. The engine owns the plan/run/summary/resume semantics
// (buildBatchRun -> runBatch -> runSummary -> resumeFromFailure); this section
// owns the house surfaces: the dialog, the batch-source inputs, the execute
// hook into the REAL export path, and the progress/summary rendering.
//
// HOUSE PLACEMENT (documented): the 🤖 toolbar button sits right after 📊
// Batch from data (the batch-render family, export-adjacent - the S55-B
// placement precedent). The dialog #batchrender-modal follows #batch-modal in
// index.html (the S31-B/S37-B/S55-B two-pane precedent: source + list left,
// run plan + progress + summary right, JS-built rows, modal-actions).
//
// BATCH SOURCE (deliverable 1 - the engine accepts compList OR projectList):
//   - 📋 Queue jobs (compList): the S53-B v2 job shape - the scheduler pool
//     (held, priority + dependsOn meta) + the live active exporter queue.
//     START re-renders the selected jobs' definitions as a FRESH unattended
//     pass (documented caveat): the queue jobs themselves keep their place in
//     the dock (✕ there cancels them) - the batch pass is independent, because
//     the engine's plan order must BE the execution order (runBatch is serial;
//     execute enqueues + waits) and the exporter has no dequeue API.
//   - 🗂 Recent projects (projectList): the S49 recent-projects list
//     (ui-prefs 'recentProjects'). Each selected project renders from its
//     SAVED FILE - read at RUN time (window.api.readProject), never
//     overwritten - through the S24-B per-job project snapshot (the exporter
//     renders job.project exactly like any other job; the live timeline stays
//     untouched). Output lands next to the project file (<project name>.mp4,
//     Windows-illegal chars slugged, per-run collision suffixes) - NO output
//     picker: an unattended run never opens a dialog.
//
// EXECUTE HOOK -> THE REAL EXPORT PATH (deliverable 2): every step's spec
// rides the S53-B funnel enqueueQueueJobs() (the house rule: EVERY app-side
// enqueue rides the funnel - priority/dependsOn meta, the serial gate, the
// cycle contract), which hands it to the S8 exporter pump (enqueueExports ->
// runJob -> ffmpeg). runBatch is serial, so the funnel holds at most ONE
// batch job at a time; a batch job waits behind non-batch queue work exactly
// like any other job. The hook then waits for THAT job's settle through
// onExportQueueChange and maps it to the engine contract: done ->
// { ok: true }; failed/canceled -> { ok: false, error }. Correlation is by
// SPEC IDENTITY - the (label, path, settings-reference) triple the funnel
// passes through by reference to the exporter job (the spec IS the render
// definition; two identical specs would match either settle, which is honest
// for the same definition).
//
// UNATTENDED GUARANTEE (deliverable 2 - the S41/S47/S48/S49/S56-B lesson):
// the run path NEVER opens a native dialog (no confirm/alert/prompt/
// exportDialog anywhere in this section) and never blocks on a human:
// failures, skips and stops are DATA (the engine's results/events). Progress
// rides the plan rows + the settled-count line (engine events, in-place DOM
// updates). The only toast surfaces fire AFTER the run settles (the engine
// contract explicitly allows the GUI to toast once the run is over).
// ✕/Cancel/Esc hide the dialog WITHOUT stopping the run - the unattended run
// continues in the queue dock; reopen to watch. ■ Stop is the only stop (it
// cancels the in-flight job - or removes a pool-waiting one; the remaining
// steps settle as failed/"stopped" - all resumable via ↻ Resume).
//
// SUMMARY + RESUME (deliverable 3): on run-end the dialog shows runSummary's
// count line + the failed-jobs detail; ↻ Resume remaining feeds
// resumeFromFailure(results) (failed + skipped, deps ahead of dependents)
// back into runBatch. The engine's MISSING-DEP-IN-RUN policy makes the resume
// work (deps that succeeded earlier are not in the resume run -> satisfied).
// Resume results MERGE into the first run's results by id, so the summary
// always describes the WHOLE batch.
//
// RESTART-PERSISTENCE INTERPLAY (deliverable 4): batch jobs ride the funnel,
// so they ride the S35/S53-B queue persistence - the 400ms debounced ui-prefs
// 'exportQueue' snapshot covers them like any queued job, and a crash/kill
// mid-batch restores them through the dock's Interrupted list (per-job
// Requeue/Discard, NEVER auto-resumed - the task-71 contract). Two documented
// boundaries: (1) snapshot-carrying jobs (projectList renders, S55-B-style
// queue jobs) are excluded from the snapshot (the S35 rule - restoring one
// without its materialised timeline would render the wrong content); (2) the
// RUN itself is not persisted (the engine is stateless) - an interrupted
// batch restores as individual interrupted queue jobs, and RESUME is the
// within-session recovery path; the results are plain data, so a future
// sprint can persist them (documented boundary, out of S57-B scope).

let brSourceId = 'queue';       // 'queue' | 'projects' - the selected batch source
let brSelection = new Set();    // selected item keys of the CURRENT source (queue: job ids; projects: paths)
let brItems = [];               // the enumerated source items (brEnumerateSources)
let brLastPlan = null;          // last buildBatchRun result ({ ok, plan, cycle, warnings })
let brResults = null;           // last runBatch results - plain data (merge across resumes)
let brPhase = 'source';         // 'source' | 'running' | 'done'
let brRunning = false;          // the run in flight (re-entrance guard; START coalesces)
let brCancelRequested = false;  // ■ Stop: the engine has no pause - remaining steps settle as failed/"stopped"
let brRunTotal = 0;             // the settled-progress denominator (this run's step count)
let brRunDone = 0;              // the settled-progress numerator (job-settle events this run)
let brRunOutPaths = new Set();  // per-run output-path dedupe (projectList collision suffixes)
let brWaitTriple = null;        // { label, path, settings } - the in-flight batch job's spec identity
let brLastSpecError = null;     // the localized materialization refusal reason (a failed-job error)

// The engine status vocabulary (the row status chips); 'pending'/'rendering'
// are GUI-side progress states, everything settle-related is an engine status.
const BR_STATE_TEXT = {
  pending: 'batchrender.state.pending', rendering: 'batchrender.state.rendering',
  succeeded: 'batchrender.state.succeeded', failed: 'batchrender.state.failed',
  skipped: 'batchrender.state.skipped'
};

// ---------- batch source enumeration ----------

// The compList source: the S53-B v2 job shape (id/label/priority/dependsOn
// are the batch-relevant fields; the engine passes every other field - and
// the entry itself - through untouched). Pool entries carry the v2 meta;
// live jobs carry the stamped meta (pre-v2 jobs degrade to the engine
// defaults: 'normal' + []).
function brQueueItems() {
  const out = [];
  for (const p of schedPending) {
    out.push({
      id: p.id, label: p.label, path: p.path, settings: p.settings,
      project: p.project || null, priority: p.priority, dependsOn: p.dependsOn, src: 'pool'
    });
  }
  for (const j of getExportQueue()) {
    if (j.status !== 'queued' && j.status !== 'rendering') continue;
    out.push({
      id: j.id, label: j.label, path: j.path, settings: j.settings,
      project: j.project || null, priority: j.priority, dependsOn: j.dependsOn, src: 'live'
    });
  }
  return out;
}

// The projectList source: the S49 recent-projects list (junk-tolerant read).
// Entries carry { name, path } - no id of their own; the engine synthesizes
// deterministic ids (item-<index>, warned) and plans just as well (its
// INPUT KINDS contract).
async function brProjectItems() {
  const list = await readRecentProjects();
  return list.map(r => ({ name: r.name || r.path, path: r.path }));
}

function brItemKey(item) {
  return brSourceId === 'projects' ? String(item.path) : String(item.id);
}

// selectAll: a source switch re-selects everything (the N36 stance - "queue
// up dozens"; the user unticks what they don't want); a refresh keeps what
// still exists.
async function brEnumerateSources(selectAll) {
  brItems = brSourceId === 'projects' ? await brProjectItems() : brQueueItems();
  const keys = new Set(brItems.map(brItemKey));
  if (selectAll) brSelection = keys;
  else brSelection = new Set([...brSelection].filter(k => keys.has(k)));
}

// ---------- source list rendering ----------

function renderBatchRenderSourceChips() {
  const host = $('br-source-chips');
  if (!host) return;
  host.innerHTML = '';
  const defs = [
    { id: 'queue', label: t('batchrender.source.queue') },
    { id: 'projects', label: t('batchrender.source.projects') }
  ];
  for (const d of defs) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'style-chip' + (brSourceId === d.id ? ' active' : '');
    b.disabled = brRunning; // a run owns the view: the source cannot switch mid-run
    const label = document.createElement('span');
    label.textContent = d.label;
    b.appendChild(label);
    b.addEventListener('click', async () => {
      if (brRunning || brSourceId === d.id) return;
      brSourceId = d.id;
      await brEnumerateSources(true);
      renderBatchRenderSource();
      brRecomputePlan();
    });
    host.appendChild(b);
  }
}

function renderBatchRenderSource() {
  renderBatchRenderSourceChips();
  const note = $('br-source-note');
  if (note) {
    note.textContent = brSourceId === 'projects'
      ? t('batchrender.source.projects.note')
      : t('batchrender.source.queue.note');
  }
  const list = $('br-list');
  if (!list) return;
  list.innerHTML = '';
  if (!brItems.length) {
    const empty = document.createElement('div');
    empty.className = 'bt-preview-empty';
    empty.textContent = brSourceId === 'projects'
      ? t('batchrender.source.empty.projects')
      : t('batchrender.source.empty.queue');
    list.appendChild(empty);
    return;
  }
  for (const item of brItems) {
    const row = document.createElement('label');
    row.className = 'brs-src-row';
    row.setAttribute('role', 'listitem'); // #br-list is role="list"
    const chk = document.createElement('input');
    chk.type = 'checkbox';
    chk.checked = brSelection.has(brItemKey(item));
    chk.disabled = brRunning;
    chk.setAttribute('aria-label', String(item.label || item.name || item.path));
    chk.addEventListener('change', () => {
      const key = brItemKey(item);
      if (chk.checked) brSelection.add(key); else brSelection.delete(key);
      brRecomputePlan();
    });
    const name = document.createElement('span');
    name.className = 'brs-src-name';
    name.textContent = brSourceId === 'projects' ? (item.name || item.path) : (item.label || item.path);
    const meta = document.createElement('span');
    meta.className = 'brs-src-meta';
    meta.textContent = item.path;
    meta.title = item.path;
    row.append(chk, name, meta);
    if (brSourceId === 'queue' && item.src) {
      const badge = document.createElement('span');
      badge.className = 'brs-badge';
      badge.textContent = item.src === 'pool' ? t('batchrender.badge.pool') : t('batchrender.badge.live');
      row.appendChild(badge);
    }
    list.appendChild(row);
  }
}

function brSelectAll(on) {
  if (brRunning) return;
  brSelection = on ? new Set(brItems.map(brItemKey)) : new Set();
  renderBatchRenderSource();
  brRecomputePlan();
}

async function brRefreshSources() {
  if (brRunning) return;
  await brEnumerateSources(false); // keep what still exists
  renderBatchRenderSource();
  brRecomputePlan();
}

// ---------- run-plan preview (buildBatchRun) ----------

function brSelectedItems() {
  return brItems.filter(it => brSelection.has(brItemKey(it)));
}

// The live recompute: the engine plans the WHOLE selection (priority-aware +
// dependency-safe order, composed with queueModel.resolveDependencies); a
// cycle REFUSES the batch exactly like the dock's scheduler (same verdict,
// same data). The plan VIEW is owned by the source phase: the 'done' phase
// keeps the results-owned rows (they carry the run statuses) while the fresh
// plan still feeds the START button state + a later run.
function brRecomputePlan() {
  brLastPlan = buildBatchRun(brSelectedItems());
  if (brPhase === 'source') renderBatchRenderPlan();
  brRenderRunControls();
}

function renderBatchRenderPlan() {
  const meta = $('br-plan-meta');
  const cycleEl = $('br-cycle-error');
  const host = $('br-plan');
  const warningsEl = $('br-warnings');
  if (meta) {
    meta.textContent = (brLastPlan && brLastPlan.ok)
      ? t('batchrender.plan.meta', { n: brLastPlan.plan.length })
      : t('batchrender.plan.empty');
  }
  // CYCLE REFUSAL SURFACED (deliverable 1): the engine's ok:false verdict
  // (any cycle, self-dep included) shows verbatim + disables START - the
  // batch "runs nothing" per the engine contract, like the dock's refusal.
  if (cycleEl) {
    if (brLastPlan && !brLastPlan.ok) {
      cycleEl.textContent = t('batchrender.plan.cycle', { error: brLastPlan.error || '' });
      cycleEl.classList.remove('hidden');
    } else {
      cycleEl.textContent = '';
      cycleEl.classList.add('hidden');
    }
  }
  if (warningsEl) {
    warningsEl.innerHTML = '';
    const ws = (brLastPlan && Array.isArray(brLastPlan.warnings)) ? brLastPlan.warnings : [];
    if (ws.length) {
      const head = document.createElement('b');
      head.textContent = t('batchrender.warn.head');
      warningsEl.appendChild(head);
      for (const w of ws) {
        const line = document.createElement('div');
        line.textContent = t('batch.warnline', { w });
        warningsEl.appendChild(line);
      }
    }
  }
  if (!host) return;
  host.innerHTML = '';
  const plan = (brLastPlan && brLastPlan.ok) ? brLastPlan.plan : [];
  if (!plan.length) {
    const empty = document.createElement('div');
    empty.className = 'bt-preview-empty';
    empty.textContent = t('batchrender.plan.empty');
    host.appendChild(empty);
    return;
  }
  // dep chips resolve their labels through the plan itself (a dep id is a
  // batch entry id; a gone id shows raw - the engine's MISSING-DEP policy
  // drops such edges with a warning instead).
  const labelById = new Map(plan.map(s => [s.id, s.label]));
  for (const step of plan) {
    const row = document.createElement('div');
    row.className = 'brs-plan-row pending';
    row.dataset.id = step.id;
    row.setAttribute('role', 'listitem'); // #br-plan is role="list"
    const badge = document.createElement('span');
    badge.className = 'bt-preview-order';
    badge.textContent = String(step.seq + 1);
    const main = document.createElement('div');
    main.className = 'brs-plan-main';
    const name = document.createElement('div');
    name.className = 'brs-plan-name';
    name.textContent = step.label;
    const chips = document.createElement('div');
    chips.className = 'bt-preview-chips';
    if (step.priority && step.priority !== 'normal') {
      const pc = document.createElement('span');
      pc.className = 'bt-preview-chip brs-chip-prio';
      pc.textContent = t(PRIO_TEXT[step.priority] || PRIO_TEXT.normal);
      chips.appendChild(pc);
    }
    for (const dep of (step.dependsOn || [])) {
      const dc = document.createElement('span');
      dc.className = 'bt-preview-chip';
      dc.textContent = '→ ' + (labelById.get(dep) || dep);
      chips.appendChild(dc);
    }
    main.append(name, chips);
    const status = document.createElement('span');
    status.className = 'brs-status pending';
    status.textContent = t(BR_STATE_TEXT.pending);
    row.append(badge, main, status);
    host.appendChild(row);
  }
}

// ---------- progress rows (progress as DATA - engine events, in place) ----------

function brFindRow(id) {
  const host = $('br-plan');
  if (!host || typeof id !== 'string') return null;
  for (const row of host.children) {
    if (row.dataset && row.dataset.id === id) return row;
  }
  return null;
}

function brSetRowStatus(id, status) {
  const row = brFindRow(id);
  if (!row) return;
  row.className = 'brs-plan-row ' + status;
  const chip = row.querySelector('.brs-status');
  if (chip) {
    chip.className = 'brs-status ' + status;
    chip.textContent = t(BR_STATE_TEXT[status] || status);
  }
}

function brRenderProgress() {
  const el = $('br-progress');
  if (!el) return;
  if (brPhase === 'source') { el.classList.add('hidden'); return; }
  el.classList.remove('hidden');
  el.textContent = t('batchrender.progress', { done: brRunDone, total: brRunTotal });
}

// The engine's onEvent hook: progress rides plan-row status chips + the
// settled-count line. NO dialogs, NO blocking - an unattended run is never
// watched by a human on purpose. (A broken listener is the engine's problem
// - it catches; this one is defensive anyway.)
function brOnRunEvent(ev) {
  if (!ev || typeof ev !== 'object') return;
  if (ev.type === 'run-start') {
    brRunTotal = Number(ev.total) || 0;
    brRunDone = 0;
  } else if (ev.type === 'job-start') {
    brSetRowStatus(ev.id, 'rendering');
  } else if (ev.type === 'job-settle') {
    brRunDone++;
    const status = BATCH_STATUSES.includes(ev.status) ? ev.status : 'failed';
    brSetRowStatus(ev.id, status);
    // the skip/fail reason rides the row title (the result row itself carries
    // it for the summary; the title is the hover affordance)
    const row = brFindRow(ev.id);
    if (row && typeof ev.error === 'string' && ev.error) row.title = ev.error;
  } else if (ev.type === 'warning') {
    // a run-time warning (a junk plan step etc.) rides the warnings area -
    // data, not a dialog
    const el = $('br-warnings');
    if (el) {
      const line = document.createElement('div');
      line.textContent = t('batch.warnline', { w: typeof ev.message === 'string' ? ev.message : String(ev.message) });
      el.appendChild(line);
    }
  }
  // run-end: the driver renders the summary after runBatch resolves.
  brRenderProgress();
}

// ---------- the execute hook -> the REAL export path ----------

// The spec-identity match: the funnel passes label/path/settings through BY
// REFERENCE to the exporter job, so the triple identifies this batch's job in
// the live queue (the pool holds the same reference - brStopClick checks both).
function brMatchLive(j) {
  return !!(j && brWaitTriple && j.label === brWaitTriple.label
    && j.path === brWaitTriple.path && j.settings === brWaitTriple.settings);
}

function brInPoolByTriple() {
  return !!(brWaitTriple && schedPending.some(p => p.label === brWaitTriple.label
    && p.path === brWaitTriple.path && p.settings === brWaitTriple.settings));
}

// Wait for THIS batch job's settle through the exporter's event channel. The
// settle event can only fire after the pump's async runJob, and the subscribe
// happens in the same task as the enqueue, so no settle can be missed - the
// pre-check covers the pathological already-settled case. The interval is the
// STOP safety net: ■ Stop removes a POOL-waiting job (no settle event ever
// fires for it) - the timer notices the job gone from BOTH queues after a
// stop request and resolves it as stopped.
function brWaitJobSettle() {
  return new Promise((resolve) => {
    if (!brWaitTriple) { resolve(null); return; }
    let done = false;
    let stopTimer = null;
    const finish = (job) => {
      if (done) return;
      done = true;
      if (stopTimer) clearInterval(stopTimer);
      off();
      resolve(job);
    };
    const off = onExportQueueChange((type, job) => {
      if (type !== 'settle' || !brMatchLive(job)) return;
      finish(job);
    });
    const existing = getExportQueue().find(brMatchLive);
    if (existing && existing.status !== 'queued' && existing.status !== 'rendering') {
      finish(existing);
      return;
    }
    stopTimer = setInterval(() => {
      if (!brCancelRequested) return;
      if (getExportQueue().some(j => brMatchLive(j) && (j.status === 'queued' || j.status === 'rendering'))) return;
      if (brInPoolByTriple()) return;
      finish(null); // gone: STOP removed it
    }, 400);
  });
}

// The step's render definition -> the S8 spec { label, path, settings,
// project? }. compList items ARE the spec (label/path/settings ride the job);
// projectList items materialize from the project's saved FILE at RUN time
// (the S24-B per-job snapshot). Returns null + sets brLastSpecError (a
// localized reason) when the job cannot render - the failure is DATA (the
// engine captures it + continues).
async function brMaterializeSpec(step) {
  brLastSpecError = null;
  const job = step && step.job;
  if (!job || typeof job !== 'object') {
    brLastSpecError = t('batchrender.execute.nojob');
    return null;
  }
  if (job.settings && typeof job.settings === 'object' && !Array.isArray(job.settings)) {
    // compList (queue job shape): the job's own render definition.
    if (typeof job.path !== 'string' || !job.path) {
      brLastSpecError = t('batchrender.execute.nopath');
      return null;
    }
    const spec = { label: job.label || (step.label) || job.path, path: job.path, settings: job.settings };
    if (job.project && typeof job.project === 'object') spec.project = job.project;
    return spec;
  }
  // projectList (name-only entry): read + validate the project file, build
  // the settings (the project's own geometry/fps + the S55-B high-quality
  // mp4 stance, the encoder from the export dialog's state) and derive the
  // output path next to the project file.
  const path = typeof job.path === 'string' ? job.path : '';
  if (!path) {
    brLastSpecError = t('batchrender.execute.nopath');
    return null;
  }
  let text = '';
  try { text = await window.api.readProject(path); } catch (e) { text = ''; }
  if (typeof text !== 'string' || !text.trim()) {
    brLastSpecError = t('batchrender.project.readfail');
    return null;
  }
  let p = null;
  try { p = JSON.parse(text); } catch (e) { p = null; }
  if (!p || typeof p !== 'object' || Array.isArray(p)) {
    brLastSpecError = t('batchrender.project.parsefail');
    return null;
  }
  // Minimal shape guard (the exporter renders defensively - num() fallbacks +
  // per-clip skip warnings - but a file with no tracks/media is a failed job,
  // not a crash). The snapshot is the file's own shape, read-only (the 24B
  // contract: the exporter never mutates a job's project snapshot).
  if (!Array.isArray(p.tracks) || !Array.isArray(p.media)) {
    brLastSpecError = t('batchrender.project.badshape');
    return null;
  }
  const width = Math.max(2, Math.round(Number(p.width) || 1920));
  const height = Math.max(2, Math.round(Number(p.height) || 1080));
  const fps = clamp(Math.round(Number(p.fps) > 0 ? Number(p.fps) : 30), 1, 120);
  const loudnorm = !!(p.mix && p.mix.loudnorm);
  const ducking = !!(p.mix && p.mix.ducking);
  const enc = selectedEncoderForExport(); // the export dialog's encoder state (the S55-B/S32-B stance)
  const settings = {
    width, height, fps, quality: 'high', format: 'mp4', loudnorm, ducking,
    encoder: enc ? enc.name : undefined,
    encoderPreset: enc && enc.preset ? enc.preset : undefined
  };
  // Output next to the project file: <project name>.mp4 (Windows-illegal
  // chars slugged; per-run collision suffixes - two same-named projects in
  // one folder never overwrite each other silently). NO output picker: an
  // unattended run never opens a dialog.
  const slash = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/'));
  const dir = slash >= 0 ? path.slice(0, slash + 1) : '';
  const baseRaw = String(
    (typeof p.name === 'string' && p.name.trim()) ? p.name
      : (typeof job.name === 'string' && job.name.trim()) ? job.name : 'project'
  ).replace(/[<>:"/\\|?*\u0000-\u001F]/g, '_').trim() || 'project';
  let out = dir + baseRaw + '.mp4';
  let n = 2;
  while (brRunOutPaths.has(out.toLowerCase())) out = dir + baseRaw + '-' + (n++) + '.mp4';
  brRunOutPaths.add(out.toLowerCase());
  return { label: step.label || job.name || baseRaw, path: out, settings, project: p };
}

// The engine's execute hook (deliverable 2): every outcome is { ok, error }
// data - the engine captures failures and CONTINUES (one bad render never
// aborts the batch). No dialog, no throw, no native confirm - the unattended
// contract.
async function brExecuteStep(step) {
  if (brCancelRequested) return { ok: false, error: t('batchrender.stopped') };
  const spec = await brMaterializeSpec(step);
  if (!spec) return { ok: false, error: brLastSpecError || t('batchrender.execute.enqueuefail') };
  // The S53-B house rule: EVERY app-side enqueue rides the funnel. The batch
  // is serial, so the funnel holds at most ONE batch job at a time; the job
  // waits behind non-batch queue work exactly like any other job.
  const added = enqueueQueueJobs([spec]);
  if (!added) return { ok: false, error: t('batchrender.execute.enqueuefail') };
  brWaitTriple = { label: spec.label, path: spec.path, settings: spec.settings };
  try {
    const job = await brWaitJobSettle();
    if (!job) return { ok: false, error: t('batchrender.stopped') }; // defensive: the STOP path
    if (job.status === 'done') return { ok: true };
    if (job.status === 'canceled') {
      return { ok: false, error: brCancelRequested ? t('batchrender.stopped') : t('batchrender.canceled') };
    }
    return {
      ok: false,
      error: (typeof job.error === 'string' && job.error) ? job.error : t('batchrender.execute.renderfail')
    };
  } finally {
    brWaitTriple = null;
  }
}

// ---------- the run driver (summary + resume) ----------

// Resume results MERGE into the first run's results by id (the resume plan
// carries the SAME ids + job references): the summary always describes the
// WHOLE batch, in the original execution order.
function brMergeResults(prev, next) {
  if (!Array.isArray(prev)) return next;
  const byId = new Map();
  for (const r of (Array.isArray(next) ? next : [])) {
    if (r && typeof r === 'object' && typeof r.id === 'string') byId.set(r.id, r);
  }
  return prev.map(r => (r && typeof r === 'object' && byId.has(r.id)) ? byId.get(r.id) : r);
}

// The one run driver: START feeds the buildBatchRun result, RESUME feeds
// resumeFromFailure's bare step array (runBatch accepts both - its
// normalizePlanSteps contract). merge=true keeps the earlier results under
// the resume (the whole-batch summary).
async function brRun(steps, merge) {
  if (brRunning) return; // re-entrance guard (the S41 sample-load stance)
  brRunning = true;
  brCancelRequested = false;
  brRunTotal = Array.isArray(steps) ? steps.length
    : (steps && Array.isArray(steps.plan) ? steps.plan.length : 0);
  brRunDone = 0;
  brRunOutPaths = new Set();
  brPhase = 'running';
  if (!merge) {
    brResults = null;
    // fresh rows for the fresh plan (the results view releases; a resume
    // keeps its rows - the resumed ids re-settle in place)
    renderBatchRenderPlan();
  }
  brRenderRunControls();
  brRenderProgress();
  setStatus(t('batchrender.running.status', { done: 0, total: brRunTotal }));
  // The run has started - the toast announces it ONCE (non-blocking; the run
  // itself never waits on a human).
  toast(t('batchrender.started.toast', { n: brRunTotal }), 'info', 4600);
  let results = [];
  try {
    results = await runBatch(steps, { execute: brExecuteStep, onEvent: brOnRunEvent });
  } catch (e) {
    // runBatch never throws (the engine contract) - a throw here would be an
    // engine misuse; surface it as data + a toast, never a crash.
    toast(t('batchrender.runfail', { message: (e && e.message) || String(e) }), 'bad', 7000);
  }
  brResults = merge ? brMergeResults(brResults, results) : results;
  brRunning = false;
  brPhase = 'done';
  brRenderRunControls();
  brRenderProgress();
  const summary = runSummary(brResults);
  brRenderSummary(summary);
  setStatus(t('batchrender.done.status', {
    succeeded: summary.succeeded, failed: summary.failed, skipped: summary.skipped
  }));
  // The run has SETTLED - the engine contract explicitly allows the GUI to
  // toast once the run is over ("the GUI decides whether to toast, badge the
  // dock, or open a modal after the run settles").
  toast(t('batchrender.done.toast', {
    succeeded: summary.succeeded, failed: summary.failed, skipped: summary.skipped
  }), (summary.failed || summary.skipped) ? 'warn' : 'good', 7000);
}

function brRenderSummary(summary) {
  const box = $('br-summary');
  const errs = $('br-errors');
  if (box) {
    box.textContent = t('batchrender.summary', {
      succeeded: summary.succeeded, failed: summary.failed, skipped: summary.skipped
    });
    box.classList.remove('hidden');
  }
  if (errs) {
    errs.innerHTML = '';
    if (summary.errors.length) {
      const head = document.createElement('b');
      head.textContent = t('batchrender.summary.errors.head');
      errs.appendChild(head);
      for (const e of summary.errors) {
        const line = document.createElement('div');
        line.textContent = t('batchrender.error.line', { label: e.label || e.id || '?', error: e.error || '' });
        errs.appendChild(line);
      }
      errs.classList.remove('hidden');
    } else {
      errs.classList.add('hidden');
    }
  }
}

function brRenderRunControls() {
  const start = $('br-start'), stop = $('br-stop'), resume = $('br-resume');
  const running = brPhase === 'running';
  if (start) {
    start.classList.toggle('hidden', running);
    start.disabled = running || !brLastPlan || !brLastPlan.ok || !brSelectedItems().length;
  }
  if (stop) stop.classList.toggle('hidden', !running);
  if (resume) {
    const remaining = brResults ? resumeFromFailure(brResults).length : 0;
    resume.classList.toggle('hidden', running || brPhase !== 'done' || remaining === 0);
  }
  const refresh = $('br-refresh');
  if (refresh) refresh.disabled = running;
  const all = $('br-select-all'), none = $('br-select-none');
  if (all) all.disabled = running;
  if (none) none.disabled = running;
}

// ---------- the dialog open/close + the run controls ----------

// The dialog is a VIEW: closing it never stops an in-flight run (the
// unattended contract - the run lives on in the queue dock).
async function openBatchRender() {
  brPhase = brRunning ? 'running' : (brResults ? 'done' : 'source');
  await brEnumerateSources(!brResults); // fresh open: select all; reopen: keep
  renderBatchRenderSource();
  if (brRunning || brPhase === 'done') {
    // The plan view is owned by the run/results: re-render the controls from
    // the last plan + results (no fresh buildBatchRun - the row ids/labels
    // must stay put; the results' statuses ride the rows).
    brRenderRunControls();
    brRenderProgress();
    if (brResults) {
      for (const r of brResults) brSetRowStatus(r.id, r.status);
      brRenderSummary(runSummary(brResults));
    }
  } else {
    brRecomputePlan(); // fresh: the selection default + the live plan preview
    brRenderRunControls();
    brRenderProgress();
    const summaryBox = $('br-summary');
    if (summaryBox) summaryBox.classList.add('hidden');
    const errs = $('br-errors');
    if (errs) errs.classList.add('hidden');
  }
  $('batchrender-modal').classList.remove('hidden');
}

function closeBatchRender() {
  // hide ONLY - an in-flight run keeps going (the queue dock shows it).
  const m = $('batchrender-modal');
  if (m) m.classList.add('hidden');
}

// ▶ Start: re-plan from the CURRENT selection (the source list may have moved
// since the last preview), then drive the run. A cycle refusal leaves the
// dialog as-is (the banner names the path; START is disabled anyway).
function brStartClick() {
  if (brRunning) return;
  brRecomputePlan();
  if (!brLastPlan || !brLastPlan.ok || !brLastPlan.plan.length) return;
  void brRun(brLastPlan, false);
}

// ↻ Resume remaining: the failed + skipped steps (deps ahead of dependents)
// back into runBatch (the engine's MISSING-DEP-IN-RUN policy makes it work).
function brResumeClick() {
  if (brRunning || !brResults) return;
  const remaining = resumeFromFailure(brResults);
  if (!remaining.length) { toast(t('batchrender.resume.none'), 'info'); return; }
  void brRun(remaining, true);
}

// ■ Stop: the engine has no pause - STOP is a settle-everything stop. It
// cancels the in-flight job (it settles 'canceled' -> a failed step with the
// stopped reason -> the run CONTINUES to its end) or removes a pool-waiting
// one (brWaitJobSettle's safety net resolves it as stopped); every later
// step settles stopped without enqueueing. All of it stays RESUMABLE.
function brStopClick() {
  if (!brRunning || brCancelRequested) return;
  brCancelRequested = true;
  const live = getExportQueue().find(j => brMatchLive(j) && (j.status === 'queued' || j.status === 'rendering'));
  if (live) { cancelExportJob(live.id); return; }
  const held = schedPending.find(p => brWaitTriple && p.label === brWaitTriple.label
    && p.path === brWaitTriple.path && p.settings === brWaitTriple.settings);
  if (held) cancelHeldJob(held.id);
}

function wireBatchRender() {
  $('btn-batchrender').addEventListener('click', () => { void openBatchRender(); });
  $('br-close').addEventListener('click', closeBatchRender);
  $('br-cancel').addEventListener('click', closeBatchRender); // hide only - the run continues
  $('br-start').addEventListener('click', brStartClick);
  $('br-stop').addEventListener('click', brStopClick);
  $('br-resume').addEventListener('click', brResumeClick);
  $('br-refresh').addEventListener('click', () => { void brRefreshSources(); });
  $('br-select-all').addEventListener('click', () => brSelectAll(true));
  $('br-select-none').addEventListener('click', () => brSelectAll(false));
}

// ---------- Sprint 42 (task-81): Transcript Round 2 ----------
// Three panel actions on the same chip flow: ⏱ bulk auto-timing, 🔊 voice
// replace (the Overdub-style stretch) and the cue-scoped search box.
//
// BULK TIMING PATH DECISION (documented per the task brief): the PCM ENVELOPE
// path. Every target cue runs findSpeechClip + sliceCueWindow +
// estimateWordTimings through getWordAudio - the S33-B decode cache (one
// fetch + decodeAudioData per media per project session; a re-run is instant).
// Cues with no audio underneath, or media that fails to decode, are SKIPPED
// with a warning and counted (the timeAllCues failedMedia precedent: a source
// that failed once is not retried within the run) - the batch never writes
// even-distribution fake timings into cue.words, because word-level captions
// (karaoke highlighting, ASS output) would present them as real. The pure
// batch semantics (target selection, failure isolation, cancel, ONE result
// object) live in transcript.js (bulkTimingTargets + runBulkEstimation) and
// are pinned by tests/transcript.test.mjs; this section is the wiring.
//
// HISTORY/BATCH SEMANTICS: runBulkEstimation collects every patch into ONE
// result object; the apply below does exactly ONE pushHistory for the whole
// batch (the timeAllCues house bulk pattern), then patches cue.words by cue
// id and emits 'change' once. A cancelled batch keeps the patches collected
// so far - they still apply as the single undo step.
//
// VOICE REPLACE (the stretch) DECISION (documented loudly): shipped as the
// honest minimum viable OVERLAY - the synthesized wav is imported like any
// media and placed as a clip on a DEDICATED "Overdub" audio track (reused
// across runs), aligned to the selected word's start. NO destructive clip
// surgery: the original speech stays underneath, and the overdub clip can be
// trimmed/moved/deleted like any clip. Destructive segment replacement was
// NOT attempted: deleteWordRange + planFillerCuts cut the ORIGINAL track,
// but an in-place source swap (trim the spoken span, ripple the track, drop
// the wav at the same timeline position as ONE step) would need new store
// surface - out of the contained scope for this sprint. Everything the
// overlay needs already exists (tts:speak IPC, importMedia, makeClip), so
// main.js/preload.js stay untouched.
const OVERDUB_TRACK_NAME = 'Overdub'; // stable data token - never locale-translated

function trShowBulkProgress(done, total) {
  const box = $('tr-bulk-progress');
  const txt = $('tr-bulk-text');
  if (txt) txt.textContent = t('transcript.estimate.progress', { done, total });
  if (box) box.classList.remove('hidden');
}

function trHideBulkProgress() {
  const box = $('tr-bulk-progress');
  if (box) box.classList.add('hidden');
}

// ⏱ Estimate all timings: every cue lacking word timings -> the PCM envelope
// estimate, batched with a cancelable n/m progress row. ONE undo step.
async function trEstimateAllTimings() {
  if (trSession.bulkRunning) return; // re-entrance guard (the button stays live)
  const { targets } = bulkTimingTargets(state.project);
  if (!targets.length) { toast(t('tr.toast.bulk.none'), 'info'); return; }
  trSession.bulkRunning = true;
  trSession.bulkCancel = false;
  const estBtn = $('tr-estimate');
  if (estBtn) estBtn.disabled = true; // the batch owns the button while it runs
  setStatus(t('subs.autotime.status'));
  // A source that fails to decode once is not retried within this run
  // (the timeAllCues failedMedia precedent).
  const failedMedia = new Set();
  const estimateOne = async (target) => {
    const found = findSpeechClip(target.start, target.end);
    if (!found || failedMedia.has(found.media.id)) return null; // skip, never abort
    let audio;
    try {
      audio = await getWordAudio(found.media);
    } catch (e) {
      failedMedia.add(found.media.id);
      return null;
    }
    const samples = sliceCueWindow(audio, found, target.start, target.end);
    const timings = estimateWordTimings({
      samples, sampleRate: audio.sampleRate, words: target.tokens, cueStart: target.start, cueEnd: target.end
    });
    return timings.length ? timings : null;
  };
  let result;
  try {
    result = await runBulkEstimation(targets, estimateOne, {
      onProgress: (done, total) => trShowBulkProgress(done, total),
      isCancelled: () => trSession.bulkCancel
    });
  } finally {
    trSession.bulkRunning = false;
    trSession.bulkCancel = false;
    trHideBulkProgress();
    if (estBtn) estBtn.disabled = false;
  }
  if (!result.patches.length) {
    toast(result.cancelled
      ? t('tr.toast.bulk.cancelled')
      : t('tr.toast.bulk.nofit', { n: result.failed }), 'warn', 5200);
    setStatus(t('subs.autotime.status.none'));
    return;
  }
  pushHistory(); // ONE undo step for the whole batch (house bulk pattern)
  const cues = Array.isArray(state.project.subtitles) ? state.project.subtitles : [];
  for (const p of result.patches) {
    const cue = cues.find(c => c && c.id === p.id);
    if (cue) cue.words = p.words;
  }
  emit('change');
  renderSubs(); // the Captions tab list repaints too (timeAllCues parity)
  let msg = result.cancelled
    ? t('tr.toast.bulk.cancelled.partial', { done: result.done, total: result.total, n: result.timed })
    : (result.timed === 1 ? t('tr.toast.bulk.done.one') : t('tr.toast.bulk.done.many', { n: result.timed }));
  if (result.failed) msg += t('subs.autotime.skipped', { n: result.failed });
  toast(msg, 'good', 5600);
  setStatus(result.timed === 1 ? t('subs.autotime.status.one', { n: result.timed }) : t('subs.autotime.status.many', { n: result.timed }));
}

// 🔊 Replace with voice (Overdub-style stretch, overlay variant): the
// selected word range -> local TTS synthesis (the S12 kit, default voice) ->
// the wav lands on the dedicated "Overdub" track aligned to the selection's
// start. First use creates the track + places the clip in ONE history step
// (the createShortTracks direct-build pattern); later runs reuse the track
// (addClipToTrack carries its own single step).
function findOverdubTrack() {
  return (Array.isArray(state.project.tracks) ? state.project.tracks : [])
    .find(tr => tr && tr.kind === 'audio' && !tr.locked
      && String(tr.name || '').toLowerCase().startsWith('overdub')) || null;
}

async function trReplaceWithVoice() {
  const sel = trSession.selection;
  const model = trSession.model;
  if (!sel || !model || !model.words.length) { toast(t('tr.toast.replace.noselection'), 'warn'); return; }
  const input = $('tr-replace-text');
  const clean = sanitizeTtsText(input ? input.value : '');
  if (!clean.text) { toast(t('tr.toast.replace.needtext'), 'warn'); return; }
  if (!window.api || typeof window.api.ttsSpeak !== 'function') {
    toast(t('tts.voices.unavailable'), 'bad');
    return;
  }
  const btn = $('tr-replace');
  if (!btn || btn.disabled) return;
  btn.disabled = true;
  const label = btn.textContent;
  btn.textContent = t('tr.toast.replace.generating');
  setStatus(t('tr.toast.replace.status'));
  try {
    const ud = await window.api.userData();
    if (!ud) throw new Error('the app data folder is unavailable');
    // forward slashes everywhere: main.js confines the output to userData/tts
    const outPath = ud.replace(/\\/g, '/') + '/tts/overdub-' + Date.now() + '.wav';
    const res = await window.api.ttsSpeak({ text: clean.text, outPath, rate: 0, pitch: 0 });
    let [m] = await importMedia([res.outPath]);
    if (!m) {
      // already imported from an earlier run: find it by normalised path
      const norm = (p) => String(p || '').replace(/[\\/]+/g, '/').toLowerCase();
      m = state.project.media.find(x => norm(x.path) === norm(res.outPath));
    }
    if (!m) throw new Error('the generated voice could not be imported');
    // alignment: the selection's first word start (the playhead as fallback)
    const w = model.words[sel.from];
    const start = w && Number.isFinite(Number(w.start)) ? Number(w.start) : state.playhead;
    const track = findOverdubTrack();
    let clip;
    let trackName;
    if (track) {
      // existing dedicated track: the store call carries its own ONE step
      clip = addClipToTrack(track.id, m.id, start);
      trackName = track.name;
    } else {
      // first overdub: track + clip together in ONE history step
      // (createShortTracks direct-build pattern - addTrack/addClipToTrack
      // would each push their own entry)
      pushHistory();
      const newTrack = {
        id: uid(), kind: 'audio', name: OVERDUB_TRACK_NAME,
        height: 48, muted: false, locked: false, visible: true, clips: [],
        role: 'voice' // spoken replacement: ducking + voice presets apply
      };
      state.project.tracks.push(newTrack);
      clip = makeClip(m, start);
      newTrack.clips.push(clip);
      reconcileTrack(newTrack);
      trackName = newTrack.name;
      clearSelection();
      state.selection.add(clip.id);
      emit('change'); emit('selection');
    }
    if (!clip) throw new Error('the generated voice could not be placed');
    if (input) input.value = '';
    toast(t('tr.toast.replace.added', { name: trackName, tc: fmtTC(start) }), 'good', 5600);
    toast(t('tr.toast.replace.overlay'), 'info', 6000); // overlay, not surgery
    for (const wmsg of ((res && res.warnings) || [])) toast(wmsg, 'warn', 4600);
    setStatus(t('tr.toast.replace.done', { name: trackName }));
  } catch (e) {
    // never leave a phantom clip: the placement above only runs after a
    // successful ttsSpeak + import, so a failure here means nothing touched
    // the timeline (the generateNarration precedent).
    toast(t('tr.toast.replace.fail', { message: e.message }), 'bad');
    setStatus(t('tts.failstatus'));
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
}

// ---------- Sprint 47 (task-85): Destructive overdub replacement ----------
// "🔊 Replace (destructive)" - the in-place counterpart of the S42 overlay
// variant above: same selection + replacement text + S12 TTS kit (no new IPC:
// main.js/preload.js stay untouched), but the synthesized wav replaces the
// selected speech window IN PLACE via store.replaceSegmentWithAudio (ONE
// history step) instead of landing on the Overdub track above untouched
// speech. This pays down the S42 deferral documented above ("an in-place
// source swap ... would need new store surface"): the store surface now
// exists (trim/mute modes + ripple + reconcile), so this flow is GUI-only.
//
// CONFIRM (the S41 lesson): a destructive in-place edit gets an IN-APP
// confirm - the runtime-built house modal (the rename-dialog pattern, S19-B
// focus manager adoption included), NOT native confirm(). What will happen
// (trim vs mute preview), the window's timecode span, the replacement text
// and the undo hint are all visible BEFORE anything is synthesized. Cancel /
// Esc / ✕ close silently; nothing touches the timeline until confirm.
//
// MODE PREVIEW: the store picks trim/mute by track compatibility (an audio
// track hosts the wav -> trim; a video track cannot -> mute + Overdub
// placement); the GUI mirrors the decision for the dialog text (track.kind).
// The store remains the single source of truth - the preview is cosmetic.
//
// SINGLE-CLIP CONTRACT: the selection resolves to exactly ONE clip (the
// store API is single-clip). Orphan-only selections reuse the delete-flow's
// orphan toast; multi-clip ranges refuse with a narrow-the-selection toast;
// locked tracks refuse (the trDeleteSelection precedent).
let ovdConfirmDlg = null; // { root, title, win, mode, text, okBtn, cancelBtn, closeBtn }
let ovdPending = null;    // { clipId, trackId, start, end, text, trim } - validated, awaiting confirm
let ovdRunning = false;   // re-entry guard for the apply (the sample-flow guard precedent)

function buildOvdConfirmDialog() {
  const root = document.createElement('div');
  root.id = 'ovd-confirm-modal';
  root.className = 'modal hidden';
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');

  const box = document.createElement('div');
  box.className = 'modal-box ovd-confirm-box';

  const titleRow = document.createElement('div');
  titleRow.className = 'modal-title';
  const title = document.createElement('span');
  title.id = 'ovd-confirm-title';
  const closeBtn = document.createElement('button');
  closeBtn.id = 'ovd-confirm-close';
  closeBtn.className = 'mini close';
  closeBtn.type = 'button';
  closeBtn.textContent = '✕';
  titleRow.append(title, closeBtn);

  // body: window timecodes, the mode/undo explanation, the text preview -
  // every line re-read from the catalog on open (the BULK_ORG_COPY pattern)
  const body = document.createElement('div');
  body.className = 'modal-body ovd-confirm-body';
  const win = document.createElement('div');
  win.className = 'ovd-confirm-win';
  const mode = document.createElement('div');
  mode.className = 'ovd-confirm-mode';
  const text = document.createElement('div');
  text.className = 'ovd-confirm-text';
  body.append(win, mode, text);

  const actions = document.createElement('div');
  actions.className = 'modal-actions';
  const cancelBtn = document.createElement('button');
  cancelBtn.id = 'ovd-confirm-cancel';
  cancelBtn.className = 'tbtn';
  cancelBtn.type = 'button';
  cancelBtn.setAttribute('data-autofocus', ''); // safe default: cancel takes focus
  const okBtn = document.createElement('button');
  okBtn.id = 'ovd-confirm-ok';
  okBtn.className = 'tbtn accent big';
  okBtn.type = 'button';
  actions.append(cancelBtn, okBtn);

  box.append(titleRow, body, actions);
  root.appendChild(box);
  document.body.appendChild(root);

  ovdConfirmDlg = { root, title, win, mode, text, okBtn, cancelBtn, closeBtn };

  closeBtn.addEventListener('click', closeOvdConfirm);
  cancelBtn.addEventListener('click', closeOvdConfirm);
  okBtn.addEventListener('click', () => { trApplyDestructiveReplace(); });
  // Esc cancels THIS dialog only (the transcript modal behind stays open):
  // stopPropagation keeps the key out of the wireKeys close-everything sweep
  // (the rename-input precedent). Enter on the focused ok button confirms
  // via the native button activation; the S19-B guard keeps Space/Enter from
  // double-firing global shortcuts.
  root.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeOvdConfirm(); }
  });
}

function wireOvdConfirm() {
  buildOvdConfirmDialog(); // BEFORE wireModalFocus() in boot() - S19-B adoption
}

function openOvdConfirm(p) {
  if (!ovdConfirmDlg || !p) return;
  const d = ovdConfirmDlg;
  ovdPending = p;
  const title = t('ovd.confirm.title');
  d.title.textContent = title;
  d.root.setAttribute('aria-label', title);
  d.closeBtn.setAttribute('aria-label', t('ovd.confirm.close.aria'));
  d.closeBtn.title = t('ovd.confirm.close.aria');
  // re-read the catalog on every open: a locale switch is picked up next time
  d.win.textContent = t('ovd.confirm.win', {
    tc1: fmtTC(p.start), tc2: fmtTC(p.end), dur: fmtDur(Math.max(0, p.end - p.start))
  });
  d.mode.textContent = p.trim ? t('ovd.confirm.trim') : t('ovd.confirm.mute');
  d.text.textContent = t('ovd.confirm.text', { text: p.text });
  d.cancelBtn.textContent = t('ovd.confirm.cancel');
  d.okBtn.textContent = t('ovd.confirm.ok');
  d.okBtn.disabled = false;
  d.root.classList.remove('hidden');
}

function closeOvdConfirm() {
  if (!ovdConfirmDlg) return;
  ovdConfirmDlg.root.classList.add('hidden');
  if (!ovdRunning) ovdPending = null;
}

// "🔊 Replace (destructive)": validate the selection + text, resolve the
// single target clip, then open the house confirm modal. Nothing is
// synthesized or mutated until the user confirms.
function trReplaceDestructive() {
  const sel = trSession.selection;
  const model = trSession.model;
  if (!sel || !model || !model.words.length) { toast(t('tr.toast.destr.noselection'), 'warn'); return; }
  const input = $('tr-replace-text');
  const clean = sanitizeTtsText(input ? input.value : '');
  if (!clean.text) { toast(t('tr.toast.replace.needtext'), 'warn'); return; }
  if (!window.api || typeof window.api.ttsSpeak !== 'function') {
    toast(t('tts.voices.unavailable'), 'bad');
    return;
  }
  if (ovdRunning) return; // the apply is in flight; the button is disabled anyway
  // the selection -> ONE segment bound pair (the wordtiming helper) + ONE clip
  const bounds = wordRangeBounds(model.words, sel.from, sel.to);
  if (!bounds) { toast(t('tr.toast.destr.noselection'), 'warn'); return; }
  const lockedIds = new Set();
  for (const tr of state.project.tracks) {
    if (tr.locked) for (const c of tr.clips) lockedIds.add(c.id);
  }
  const clipIds = new Set();
  for (let i = sel.from; i <= sel.to; i++) {
    const w = model.words[i];
    if (w && w.clipId != null) clipIds.add(w.clipId);
  }
  if (!clipIds.size) { toast(t('tr.toast.orphan'), 'info'); return; }
  if (clipIds.size > 1) {
    // the store API is single-clip; a spanning selection refuses (documented
    // in the S47 section header) instead of half-replacing
    toast(t('tr.toast.destr.multiclip', { n: clipIds.size }), 'warn', 5200);
    return;
  }
  const clipId = [...clipIds][0];
  for (const id of clipIds) if (lockedIds.has(id)) { toast(t('tr.toast.locked'), 'warn'); return; }
  const track = findClipTrack(clipId);
  if (!track) { toast(t('tr.toast.destr.fail', { message: 'the selected clip is not on any track' }), 'bad'); return; }
  // the store picks trim/mute by compatibility; mirror it for the dialog text
  // (cosmetic - the store is the single source of truth)
  const trim = track.kind !== 'video';
  openOvdConfirm({ clipId, trackId: track.id, start: bounds.start, end: bounds.end, text: clean.text, trim });
}

// The confirmed apply: TTS synthesis (the S12 kit, the overlay's exact call
// shape) -> importMedia -> store.replaceSegmentWithAudio (ONE history step).
// A failure anywhere before the store call leaves the timeline untouched (the
// overlay's no-phantom-clip precedent); after it, the surgery itself is one
// atomic step, so undo (Ctrl+Z) is the full recovery.
async function trApplyDestructiveReplace() {
  const p = ovdPending;
  if (!p || ovdRunning) return;
  const d = ovdConfirmDlg;
  if (d) d.okBtn.disabled = true; // the dialog stays open until the result lands
  const btn = $('tr-replace-destr');
  if (btn) btn.disabled = true;
  ovdRunning = true;
  const label = btn ? btn.textContent : '';
  if (btn) btn.textContent = t('tr.toast.replace.generating');
  setStatus(t('tr.toast.destr.status'));
  try {
    const ud = await window.api.userData();
    if (!ud) throw new Error('the app data folder is unavailable');
    // forward slashes everywhere: main.js confines the output to userData/tts
    // (the overlay's confinement precedent; a distinct filename prefix keeps
    // destructive runs apart from overlay runs in the data folder)
    const outPath = ud.replace(/\\/g, '/') + '/tts/overdub-destr-' + Date.now() + '.wav';
    const res = await window.api.ttsSpeak({ text: p.text, outPath, rate: 0, pitch: 0 });
    let [m] = await importMedia([res.outPath]);
    if (!m) {
      // already imported from an earlier run: find it by normalised path
      const norm = (x) => String(x || '').replace(/[\\/]+/g, '/').toLowerCase();
      m = state.project.media.find(x => norm(x.path) === norm(res.outPath));
    }
    if (!m) throw new Error('the generated voice could not be imported');
    // S54-B: rides the macro wrapper (captured while recording; pass-through outside)
    const out = macro.replaceSegmentWithAudio(p.clipId, p.start, p.end, m.id, { overdubTrackName: OVERDUB_TRACK_NAME });
    if (!out) {
      // the window vanished from under the clip between confirm and apply
      // (an undo, a re-edit): nothing was replaced, no history burned - the
      // dialog closes too (retrying with the stale pending window is moot)
      toast(t('tr.toast.destr.noswap'), 'warn', 5200);
      if (d) d.root.classList.add('hidden');
      ovdPending = null;
      return;
    }
    toast(t('tr.toast.destr.done', {
      sec: fmtDur(out.removedSec),
      tc: fmtTC(out.placedStart)
    }), 'good', 6000);
    toast(out.mode === 'trim' ? t('tr.toast.destr.trim') : t('tr.toast.destr.mute'), 'info', 6000);
    if (out.overhangSec > 0) {
      toast(t('tr.toast.destr.overhang', { sec: fmtDur(out.overhangSec) }), 'warn', 5600);
    }
    for (const wmsg of ((res && res.warnings) || [])) toast(wmsg, 'warn', 4600);
    for (const wmsg of out.warnings.slice(0, 3)) toast(wmsg, 'warn', 5200);
    if (d) d.root.classList.add('hidden'); // success: the dialog closes
    ovdPending = null;
    const input = $('tr-replace-text');
    if (input) input.value = '';
    trSession.selection = null;
    trSession.anchor = null;
    trRefresh(); // drop the stale selection + re-measure for the new document
    setStatus(t('tr.toast.destr.done.status', { tc: fmtTC(out.placedStart) }));
  } catch (e) {
    // nothing touched the timeline unless the store call ran; the surgery
    // itself is ONE atomic history step either way
    toast(t('tr.toast.destr.fail', { message: e.message }), 'bad', 5600);
    setStatus(t('tts.failstatus'));
    if (d) d.root.classList.add('hidden'); // a failed run closes the dialog too
    ovdPending = null;
  } finally {
    ovdRunning = false;
    if (btn) { btn.disabled = false; btn.textContent = label; }
    if (d) d.okBtn.disabled = false;
  }
}

// Transcript search (cue-scoped): the S37 engine feeds the panel - a fresh
// buildSearchIndex per query (the fmRunSearch freshness precedent: cues mutate
// between searches), querySearch ranks the hits, hitsToCueIndexes maps them
// onto the sorted-cue positions the chip flow highlights. CLICK = seek: the
// existing chip-click behavior already seeks the playhead to the clicked
// word, so a highlighted chip click lands inside the matched cue (the
// cue-scoped vs footage-scoped distinction is documented in the search box
// title + the help row: 🔍 Find moment searches RAW FOOTAGE by spoken words;
// this box searches the CAPTION transcript of the current edit).
const TR_SEARCH_DEBOUNCE_MS = 250; // the Find moment cadence
let trSearchDebounce = null;

function trRunSearch() {
  const input = $('tr-search');
  const countEl = $('tr-search-count');
  const query = String(input ? input.value : '').trim();
  if (!query) {
    if (trSearchDebounce) { clearTimeout(trSearchDebounce); trSearchDebounce = null; }
    trSession.search = null;
    if (countEl) countEl.textContent = '';
    trRenderChips();
    return;
  }
  const index = buildSearchIndex(state.project); // fresh per query (documented above)
  const res = querySearch(index, state.project, query, { maxResults: 200 });
  const { cueIndexes } = hitsToCueIndexes(res.hits, state.project);
  trSession.search = { query, cueIndexes: new Set(cueIndexes), hitCount: res.hits.length };
  if (countEl) {
    countEl.textContent = res.hits.length
      ? t('tr.search.count', { n: cueIndexes.length, hits: res.hits.length })
      : t('tr.search.nomatch');
  }
  trScrollToFirstMatch(cueIndexes);
  trRenderChips();
}

// Scroll the chip flow to the first word of the first matching cue (the
// virtualized window math: pxPerWord is the measured average, the same
// fallback computeChipWindow uses when nothing was measured yet).
function trScrollToFirstMatch(cueIndexes) {
  const flow = $('tr-flow');
  if (!flow || !cueIndexes.length) return;
  const words = (trSession.model && trSession.model.words) || [];
  const set = new Set(cueIndexes);
  let first = -1;
  for (let i = 0; i < words.length; i++) {
    if (words[i] && set.has(words[i].cueIndex)) { first = i; break; }
  }
  if (first < 0) return;
  const px = trSession.pxPerWord > 0 ? trSession.pxPerWord : 44;
  flow.scrollTop = Math.max(0, first * px - 96);
}

function wireTranscript() {
  $('btn-transcript').addEventListener('click', openTranscript);
  $('tr-close').addEventListener('click', closeTranscript);
  $('tr-cancel').addEventListener('click', closeTranscript);
  $('tr-lang').addEventListener('change', (e) => {
    trSession.fillerLangs = ['en', 'zh'].includes(e.target.value) ? e.target.value : 'both';
    trComputeDetections();
    trRender();
  });
  $('tr-custom').addEventListener('change', (e) => {
    trSession.customFillers = String(e.target.value || '');
    trComputeDetections();
    trRender();
  });
  $('tr-highlight').addEventListener('change', (e) => {
    trSession.highlight = e.target.checked;
    trRenderChips();
  });
  $('tr-delete').addEventListener('click', trDeleteSelection);
  $('tr-clean').addEventListener('click', trCleanFillers);
  // Sprint 42 (task-81): ⏱ bulk estimation (+ its cancel), 🔊 voice replace
  // (Enter in the text field fires it, like the other dialog inputs) and the
  // cue-scoped search box (~250ms debounce; Enter runs immediately).
  $('tr-estimate').addEventListener('click', () => { trEstimateAllTimings(); });
  $('tr-bulk-cancel').addEventListener('click', () => { trSession.bulkCancel = true; });
  $('tr-replace').addEventListener('click', () => { trReplaceWithVoice(); });
  $('tr-replace-text').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); trReplaceWithVoice(); }
  });
  // Sprint 47 (task-85): the destructive in-place variant opens the house
  // confirm modal (the S41 lesson - never native confirm())
  $('tr-replace-destr').addEventListener('click', () => { trReplaceDestructive(); });
  $('tr-search').addEventListener('input', () => {
    if (trSearchDebounce) clearTimeout(trSearchDebounce);
    trSearchDebounce = setTimeout(() => { trSearchDebounce = null; trRunSearch(); }, TR_SEARCH_DEBOUNCE_MS);
  });
  $('tr-search').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      if (trSearchDebounce) { clearTimeout(trSearchDebounce); trSearchDebounce = null; }
      trRunSearch();
    }
  });

  const flow = $('tr-flow');
  // scroll -> windowed re-render (rAF-throttled)
  flow.addEventListener('scroll', () => {
    if (!trSession.open || trSession.scrollRaf) return;
    trSession.scrollRaf = requestAnimationFrame(() => {
      trSession.scrollRaf = 0;
      trRenderChips();
    });
  });
  // Selection: mousedown on a chip starts a drag (or a shift-click extends
  // from the anchor); a click without drag movement seeks the playhead to
  // the word. Mousedown on empty flow area clears the selection.
  flow.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    const words = (trSession.model && trSession.model.words) || [];
    const chip = e.target.closest ? e.target.closest('.tr-chip') : null;
    if (!chip) {
      if (trSession.selection) {
        trSession.selection = null;
        trSession.anchor = null;
        trSyncSelectionClasses();
        trUpdateSelInfo();
      }
      return;
    }
    e.preventDefault(); // no text-selection drag across the chips
    const i = Number(chip.dataset.i);
    if (!Number.isInteger(i) || i < 0 || i >= words.length) return;
    if (e.shiftKey && trSession.anchor != null) {
      trSession.selection = clampSelectionRange(trSession.anchor, i, words.length);
    } else {
      trSession.anchor = i;
      trSession.selection = { from: i, to: i };
      trSession.dragging = true;
    }
    trSyncSelectionClasses();
    trUpdateSelInfo();
  });
  flow.addEventListener('mouseover', (e) => {
    if (!trSession.dragging || trSession.anchor == null) return;
    const chip = e.target.closest ? e.target.closest('.tr-chip') : null;
    if (!chip) return;
    const words = (trSession.model && trSession.model.words) || [];
    const i = Number(chip.dataset.i);
    if (!Number.isInteger(i)) return;
    const next = clampSelectionRange(trSession.anchor, i, words.length);
    const sel = trSession.selection;
    if (next && (!sel || next.from !== sel.from || next.to !== sel.to)) {
      trSession.selection = next;
      trSyncSelectionClasses();
      trUpdateSelInfo();
    }
  });
  document.addEventListener('mouseup', () => {
    if (!trSession.dragging) return;
    trSession.dragging = false;
    // a click without drag movement seeks the playhead to the word
    const sel = trSession.selection;
    if (sel && sel.from === sel.to) {
      const words = (trSession.model && trSession.model.words) || [];
      const w = words[sel.from];
      if (w && Number.isFinite(Number(w.start))) preview.seek(Number(w.start));
    }
  });
  // keyboard activation (Enter/Space on a focused chip): select the word +
  // seek (mouse clicks are fully handled by the mousedown/mouseup pair above;
  // e.detail === 0 marks a keyboard-synthesized click)
  flow.addEventListener('click', (e) => {
    if (e.detail !== 0) return;
    const chip = e.target.closest ? e.target.closest('.tr-chip') : null;
    if (!chip) return;
    const words = (trSession.model && trSession.model.words) || [];
    const i = Number(chip.dataset.i);
    if (!Number.isInteger(i) || i < 0 || i >= words.length) return;
    trSession.anchor = i;
    trSession.selection = { from: i, to: i };
    trSyncSelectionClasses();
    trUpdateSelInfo();
    const w = words[i];
    if (w && Number.isFinite(Number(w.start))) preview.seek(Number(w.start));
  });
  // window resizes change the wrap width -> re-measure + re-render
  window.addEventListener('resize', () => {
    if (!trSession.open) return;
    trSession.pxPerWord = 0;
    trRenderChips();
  });
  // external mutations (undo/redo/store edits) refresh the open panel
  on('change', () => { if (trSession.open) trRefresh(); });
  // locale switch: the t()-driven strings re-render with the panel open
  onLocaleChange(() => { if (trSession.open) trRender(); });
}

// ---------- keyboard ----------
function isTyping(e) {
  const tag = (e.target.tagName || '').toLowerCase();
  return tag === 'input' || tag === 'textarea' || tag === 'select' || e.target.isContentEditable;
}

// ---------- remappable shortcuts (Sprint 35, task-71 item 3) ----------
// Before: every core-loop key was a hardcoded branch in wireKeys (Ctrl+Z undo,
// Space play/pause, M marker, ...) - view-only, no remap. Now the core loop
// keys live in DEFAULT_SHORTCUTS; wireKeys builds a combo->action dispatch map
// from the defaults + the ui-prefs 'shortcuts' overrides (house readUiPrefs/
// writeUiPrefs pattern - the same file as locale/smart albums/publish packs).
// The editor modal (#shortcuts-modal) views + records new combos with conflict
// detection (an in-use or reserved combo is refused with a warning, the old
// binding stays) and a reset-to-defaults button. Overrides persist per action;
// junk values are ignored at load (defaults win).
const DEFAULT_SHORTCUTS = Object.freeze({
  undo: 'Ctrl+Z',
  redo: 'Ctrl+Y',
  save: 'Ctrl+S',
  saveAs: 'Ctrl+Shift+S',
  openProject: 'Ctrl+O',
  newProject: 'Ctrl+N',
  import: 'Ctrl+I',
  export: 'Ctrl+E',
  split: 'Ctrl+K',
  selectAll: 'Ctrl+A',
  zoomFit: 'Ctrl+0',
  playPause: 'Space',
  deleteSelection: 'Delete',
  stepBack: 'ArrowLeft',
  stepFwd: 'ArrowRight',
  goStart: 'Home',
  goEnd: 'End',
  marker: 'M',
  selectTool: 'V',
  razorTool: 'R',
  help: 'F1'
});
// Combos the hardcoded branches still own (feature dialogs, J/K/L transport,
// Backspace, saveFrame, keyframes...). A remap may never take one of these.
const RESERVED_SHORTCUT_COMBOS = Object.freeze(new Set([
  'Ctrl+Shift+K', 'Ctrl+Shift+X', 'Ctrl+Shift+D', 'Ctrl+Shift+H', 'Ctrl+Shift+T',
  'Ctrl+T', 'Ctrl+Shift+B', 'Ctrl+Shift+G', 'Ctrl+M', 'Ctrl+Shift+E',
  'Backspace', 'J', 'K', 'L', 'F', '?'
]));
const SHORTCUT_MODS = ['Ctrl', 'Shift', 'Alt'];
const SHORTCUT_KEYS = new Set([
  'Space', 'Enter', 'Escape', 'Tab', 'Delete', 'Backspace', 'Home', 'End',
  'PageUp', 'PageDown', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown',
  ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split(''), ...'0123456789'.split(''),
  ...Array.from({ length: 24 }, (_, i) => 'F' + (i + 1)), '?'
]);

function isValidShortcutCombo(combo) {
  if (typeof combo !== 'string' || !combo) return false;
  const parts = combo.split('+');
  const key = parts.pop();
  if (!SHORTCUT_KEYS.has(key)) return false;
  const seen = new Set();
  for (const p of parts) {
    if (!SHORTCUT_MODS.includes(p) || seen.has(p)) return false;
    seen.add(p);
  }
  return true;
}

let shortcutOverrides = {}; // actionId -> combo (ui-prefs 'shortcuts', validated at load)
let shortcutMap = null;     // combo -> actionId (built by buildShortcutMap)
let scRecording = null;     // action id currently being re-recorded (editor)

// Canonical combo string from a KeyboardEvent-like object (test-friendly: no
// DOM types required). Ctrl and Meta (Cmd) unify to 'Ctrl'; a bare Space is
// 'Space'; single characters uppercase (so 'm' and 'M' are one binding);
// modifier-only presses return null.
function shortcutComboFromEvent(e) {
  if (!e || typeof e.key !== 'string') return null;
  if (e.key === 'Control' || e.key === 'Shift' || e.key === 'Alt' || e.key === 'Meta') return null;
  const parts = [];
  if (e.ctrlKey || e.metaKey) parts.push('Ctrl');
  if (e.shiftKey) parts.push('Shift');
  if (e.altKey) parts.push('Alt');
  let key = e.key;
  if (key === ' ') key = 'Space';
  else if (key.length === 1) key = key.toUpperCase();
  parts.push(key);
  return parts.join('+');
}

function activeShortcutCombos() {
  const out = {};
  for (const [action, def] of Object.entries(DEFAULT_SHORTCUTS)) {
    const o = shortcutOverrides ? shortcutOverrides[action] : null;
    out[action] = (typeof o === 'string' && isValidShortcutCombo(o)) ? o : def;
  }
  return out;
}

function buildShortcutMap() {
  const map = new Map();
  const combos = activeShortcutCombos();
  // Deterministic order (Object.keys of a frozen literal): the FIRST action
  // claiming a combo wins - real conflicts are refused at record time, so the
  // map only ever sees a consistent set.
  for (const action of Object.keys(DEFAULT_SHORTCUTS)) {
    const combo = combos[action];
    if (!map.has(combo)) map.set(combo, action);
  }
  shortcutMap = map;
}

async function loadShortcutPrefs() {
  shortcutOverrides = {};
  try {
    const prefs = await readUiPrefs();
    const sc = prefs.shortcuts;
    if (sc && typeof sc === 'object' && !Array.isArray(sc)) {
      for (const [action, combo] of Object.entries(sc)) {
        if (Object.prototype.hasOwnProperty.call(DEFAULT_SHORTCUTS, action)
            && typeof combo === 'string' && isValidShortcutCombo(combo)) {
          shortcutOverrides[action] = combo;
        }
      }
    }
  } catch (e) { /* junk prefs: defaults win */ }
  buildShortcutMap();
}

// Literal key map - the labels are looked up by id, never built by string
// concatenation inside the t() call (the i18n test extracts t() literals from
// source, comments included, and a concatenated fragment reads as a catalog
// key that does not exist).
const SHORTCUT_ACTION_I18N = Object.freeze({
  undo: 'shortcuts.action.undo',
  redo: 'shortcuts.action.redo',
  save: 'shortcuts.action.save',
  saveAs: 'shortcuts.action.saveAs',
  openProject: 'shortcuts.action.openProject',
  newProject: 'shortcuts.action.newProject',
  import: 'shortcuts.action.import',
  export: 'shortcuts.action.export',
  split: 'shortcuts.action.split',
  selectAll: 'shortcuts.action.selectAll',
  zoomFit: 'shortcuts.action.zoomFit',
  playPause: 'shortcuts.action.playPause',
  deleteSelection: 'shortcuts.action.deleteSelection',
  stepBack: 'shortcuts.action.stepBack',
  stepFwd: 'shortcuts.action.stepFwd',
  goStart: 'shortcuts.action.goStart',
  goEnd: 'shortcuts.action.goEnd',
  marker: 'shortcuts.action.marker',
  selectTool: 'shortcuts.action.selectTool',
  razorTool: 'shortcuts.action.razorTool',
  help: 'shortcuts.action.help'
});

function shortcutActionLabel(id) {
  const key = SHORTCUT_ACTION_I18N[id];
  return key ? t(key) : id;
}

// null when free, 'reserved' when the hardcoded branches own it, else the
// action id that already uses the combo.
function shortcutConflictFor(actionId, combo) {
  if (RESERVED_SHORTCUT_COMBOS.has(combo)) return 'reserved';
  const combos = activeShortcutCombos();
  for (const [action, c] of Object.entries(combos)) {
    if (action !== actionId && c === combo) return action;
  }
  return null;
}

// ---------- shortcut editor (modal) ----------
function renderShortcutList() {
  const host = $('sc-list');
  if (!host) return;
  host.textContent = '';
  const combos = activeShortcutCombos();
  for (const action of Object.keys(DEFAULT_SHORTCUTS)) {
    const row = document.createElement('div');
    row.className = 'sc-row';
    const label = document.createElement('span');
    label.className = 'sc-label';
    label.textContent = shortcutActionLabel(action);
    const btn = document.createElement('button');
    btn.className = 'sc-combo' + (scRecording === action ? ' recording' : '');
    btn.type = 'button';
    btn.textContent = scRecording === action ? t('shortcuts.press') : combos[action];
    btn.setAttribute('aria-label', t('shortcuts.combo.aria', { action: shortcutActionLabel(action), combo: combos[action] }));
    btn.title = t('shortcuts.combo.title');
    btn.addEventListener('click', () => {
      scRecording = scRecording === action ? null : action; // toggle recording
      const st = $('sc-status');
      if (st) st.classList.add('hidden');
      renderShortcutList();
    });
    row.append(label, btn);
    host.appendChild(row);
  }
}

function captureShortcutKey(e) {
  e.preventDefault();
  e.stopPropagation();
  if (e.key === 'Escape') { scRecording = null; renderShortcutList(); return; }
  const combo = shortcutComboFromEvent(e);
  if (!combo) return; // modifier-only press: keep listening
  const st = $('sc-status');
  const conflict = shortcutConflictFor(scRecording, combo);
  if (conflict) {
    // CONFLICT DETECTION WITH WARNINGS: refuse + explain; the old binding stays.
    if (st) {
      st.textContent = conflict === 'reserved'
        ? t('shortcuts.reserved', { combo })
        : t('shortcuts.conflict', { combo, action: shortcutActionLabel(conflict) });
      st.classList.remove('hidden');
    }
    return;
  }
  const action = scRecording;
  shortcutOverrides[action] = combo;
  scRecording = null;
  void writeUiPrefs({ shortcuts: { ...shortcutOverrides } }); // house ui-prefs pattern
  buildShortcutMap();
  renderShortcutList();
  if (st) {
    st.textContent = t('shortcuts.applied', { action: shortcutActionLabel(action), combo });
    st.classList.remove('hidden');
  }
}

function openShortcuts() {
  if (!$('shortcuts-modal')) return;
  $('shortcuts-modal').classList.remove('hidden');
  scRecording = null;
  const st = $('sc-status');
  if (st) st.classList.add('hidden');
  renderShortcutList();
}

function closeShortcuts() {
  scRecording = null;
  const m = $('shortcuts-modal');
  if (m) m.classList.add('hidden');
}

function wireShortcuts() {
  const entry = $('btn-shortcuts');
  if (entry) entry.addEventListener('click', openShortcuts);
  const close = $('sc-close');
  if (close) close.addEventListener('click', closeShortcuts);
  const done = $('sc-done');
  if (done) done.addEventListener('click', closeShortcuts);
  const reset = $('sc-reset');
  if (reset) reset.addEventListener('click', () => {
    shortcutOverrides = {};
    void writeUiPrefs({ shortcuts: {} }); // RESET-TO-DEFAULTS
    buildShortcutMap();
    renderShortcutList();
    const st = $('sc-status');
    if (st) {
      st.textContent = t('shortcuts.resetdone');
      st.classList.remove('hidden');
    }
  });
}

// Run one remappable action. Every branch preventDefaults (the historical
// wireKeys contract) and returns true so the hardcoded fallbacks never double-
// fire. Bodies are the historical wireKeys branches, moved verbatim.
function runShortcutAction(action, e) {
  switch (action) {
    case 'undo': e.preventDefault(); if (!undo()) setStatus(t('status.undo.none')); return true;
    case 'redo': e.preventDefault(); if (!redo()) setStatus(t('status.redo.none')); return true;
    case 'save': e.preventDefault(); doSave(); return true;
    case 'saveAs': e.preventDefault(); doSaveAs(); return true;
    case 'openProject': e.preventDefault(); doOpen(); return true;
    case 'newProject': e.preventDefault(); doNew(); return true;
    case 'import': e.preventDefault(); doImport(); return true;
    case 'export': e.preventDefault(); openExportModal(false); return true;
    case 'split': e.preventDefault(); if (splitAtPlayhead().length) setStatus(t('status.split')); return true;
    case 'selectAll':
      e.preventDefault();
      // selectClip(id, true) toggles, so clear first or an existing selection
      // would be inverted instead of extended (matches the context-menu action).
      clearSelection();
      for (const tr of state.project.tracks) for (const c of tr.clips) selectClip(c.id, true);
      return true;
    case 'zoomFit': e.preventDefault(); zoomFit(); return true;
    case 'playPause': e.preventDefault(); preview.togglePlay(); return true;
    case 'deleteSelection':
      e.preventDefault();
      if (deleteSelectionRouted()) { setStatus(t('status.deleted')); refreshPreviewEmpty(); } // S54-B: delete routing
      return true;
    case 'stepBack': e.preventDefault(); preview.stepFrame(e.shiftKey ? -10 : -1); return true;
    case 'stepFwd': e.preventDefault(); preview.stepFrame(e.shiftKey ? 10 : 1); return true;
    case 'goStart': e.preventDefault(); preview.stop(); return true;
    case 'goEnd': e.preventDefault(); preview.seek(timelineDuration()); return true;
    case 'marker': e.preventDefault(); addMarkerAtPlayhead(); return true;
    case 'selectTool': setTool('select'); return true;
    case 'razorTool': setTool('razor'); return true;
    case 'help': e.preventDefault(); openHelp(); return true;
    default: return false;
  }
}

function wireKeys() {
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      // S35: Esc first cancels an in-progress shortcut recording (the modal
      // stays open), then runs the historical close sweep.
      if (scRecording) { scRecording = null; renderShortcutList(); return; }
      if (tourOpen) { endTour(true); return; } // Esc skips the tour (counts as done)
      $('help-modal').classList.add('hidden');
      $('shortcuts-modal').classList.add('hidden');
      $('export-modal').classList.add('hidden');
      $('montage-modal').classList.add('hidden');
      $('autocut-modal').classList.add('hidden');
      $('scenecut-modal').classList.add('hidden');
      $('multicam-modal').classList.add('hidden');
      $('covers-modal').classList.add('hidden');
      $('review-modal').classList.add('hidden');
      $('albums-modal').classList.add('hidden');
      $('disk-modal').classList.add('hidden');
      $('versions-modal').classList.add('hidden');
      $('bulk-modal').classList.add('hidden');
      $('shorts-modal').classList.add('hidden');
      $('publishpack-modal').classList.add('hidden'); // Sprint 31B
      $('find-modal').classList.add('hidden'); // Sprint 37B
      $('batch-modal').classList.add('hidden'); // Sprint 55B
      $('batchrender-modal').classList.add('hidden'); // Sprint 57B (hide only - an in-flight unattended run keeps going)
      $('chain-modal').classList.add('hidden'); // Sprint 58B (the builder is a focused session - a sweep close discards nothing; the library is the persistence)
      $('bs-snap-modal').classList.add('hidden'); // Sprint 38B
      $('bs-montage-modal').classList.add('hidden'); // Sprint 38B
      $('card-modal').classList.add('hidden');
      $('templates-modal').classList.add('hidden');
      $('sfx-modal').classList.add('hidden');
      $('tts-modal').classList.add('hidden');
      $('format-modal').classList.add('hidden');
      // Sprint 22: the transcript editor closes with its session flags reset
      $('transcript-modal').classList.add('hidden');
      trSession.open = false;
      trSession.dragging = false;
      $('export-done').classList.add('hidden');
      $('ctxmenu').classList.add('hidden');
      // task-45: the rename dialog is built at runtime, so it is not in the
      // $() sweep above - close it through its module reference instead.
      if (renameDlg && !renameDlg.root.classList.contains('hidden')) closeRenameDialog();
      // Sprint 47 (task-85): same for the runtime-built destructive-replace
      // confirm dialog. (Its own root keydown normally intercepts Esc first -
      // this line is the belt-and-braces sweep close.)
      if (ovdConfirmDlg && !ovdConfirmDlg.root.classList.contains('hidden')) closeOvdConfirm();
      // Sprint 48 (task-86): same for the runtime-built sample-reload dialog
      // (a sweep close counts as CANCEL - the safe default; its own root
      // keydown normally intercepts Esc first).
      if (sampleConfirmDlg && !sampleConfirmDlg.root.classList.contains('hidden')) closeSampleConfirm();
      // Sprint 49 (task-87): same for the runtime-built recent-switch guard
      // (a sweep close counts as CANCEL - the safe default; its own root
      // keydown normally intercepts Esc first) and the toolbar switcher
      // popover (a sweep close is the safe default; outside-click also closes).
      if (recentSwitchDlg && !recentSwitchDlg.root.classList.contains('hidden')) closeRecentSwitchGuard();
      if (recentSwitcher) closeRecentSwitcher();
      // task-58: same for the runtime-built batch relink dialog (close is a
      // no-op mid-apply - cancel-safe by contract).
      if (relinkBatchDlg && !relinkBatchDlg.root.classList.contains('hidden')) closeRelinkBatch();
      // task-59: same for the runtime-built project health dialog.
      if (healthDlg && !healthDlg.root.classList.contains('hidden')) closeProjectHealth();
      // Sprint 59 (task-102): same for the runtime-built template-save dialog
      // (its own input keydown intercepts Esc first; this is the belt-and-
      // braces sweep close for when focus sits on the dialog's buttons -
      // the S47/S48/S49 precedent).
      if (templateSaveDlg && !templateSaveDlg.root.classList.contains('hidden')) closeTemplateSaveDialog();
      // Sprint 39B: same for the runtime-built pacing suggestion popover.
      if (pacingPopover) closePacingPopover();
      return;
    }
    if (isTyping(e)) return;
    // S19-B a11y: Space/Enter belong to the focused control - a native
    // button/link/menuitem activation must not double-fire a global shortcut
    // on top of it. (Text-like inputs are already excluded by isTyping;
    // checkbox/range inputs are <input> too.)
    const actTag = (e.target.tagName || '').toLowerCase();
    const actRole = e.target.getAttribute ? e.target.getAttribute('role') : null;
    if ((actTag === 'button' || actTag === 'a' || actTag === 'summary' || actRole === 'menuitem')
        && (e.key === ' ' || e.key === 'Enter')) return;

    // S35 (task-71 item 3): the shortcut recorder owns the keyboard entirely
    // while a combo is being captured.
    if (scRecording) { captureShortcutKey(e); return; }

    // Remappable dispatch: the ui-prefs-backed map wins over everything else.
    const combo = shortcutComboFromEvent(e);
    if (combo && shortcutMap && shortcutMap.has(combo)) {
      if (runShortcutAction(shortcutMap.get(combo), e)) return;
    }

    const mod = e.ctrlKey || e.metaKey;

    if (e.key === '?' && !mod) { e.preventDefault(); openHelp(); return; }

    if (mod) {
      const key = e.key.toLowerCase();
      // S35: the remappable mod branches (z/y/s/o/i/e/k/n/a/0) moved into
      // DEFAULT_SHORTCUTS + runShortcutAction. What remains are the fixed
      // feature shortcuts the editor refuses to hand out (RESERVED set).
      // Ctrl+Shift+K must be tested BEFORE the plain Ctrl+K split branch:
      // e.key lowercases, so the shift state is the only discriminator.
      if (key === 'k' && e.shiftKey) { e.preventDefault(); addKeyframesAtPlayhead(); return; }
      if (key === 'm') { e.preventDefault(); openMontage(); return; }
      if (key === 'x' && e.shiftKey) { e.preventDefault(); openAutoCut(); return; }
      if (key === 'd' && e.shiftKey) { e.preventDefault(); openSceneCuts(); return; }
      if (key === 'h' && e.shiftKey) { e.preventDefault(); openShorts(); return; }
      // Sprint 22: Ctrl+Shift+T opens the transcript editor (tested BEFORE
      // the plain Ctrl+T title-card branch - shift is the only discriminator)
      if (key === 't' && e.shiftKey) { e.preventDefault(); openTranscript(); return; }
      if (key === 't') { e.preventDefault(); openCardModal(); return; }
      if (key === 'b' && e.shiftKey) { e.preventDefault(); openTemplates(); return; }
      if (key === 'g' && e.shiftKey) { e.preventDefault(); $('btn-safe').click(); return; }
      if (key === 'e' && e.shiftKey) { e.preventDefault(); saveFrame(); return; }
      return;
    }

    // Fallbacks for combos the map does not own (Backspace delete alias,
    // Shift+arrows fine-step - the plain arrows are mapped - J/K/L transport,
    // F fit-cycle).
    switch (e.key) {
      case 'Backspace': e.preventDefault(); if (deleteSelectionRouted()) { setStatus(t('status.deleted')); refreshPreviewEmpty(); } return; // S54-B: delete routing
      case 'ArrowLeft': e.preventDefault(); preview.stepFrame(-10); return;
      case 'ArrowRight': e.preventDefault(); preview.stepFrame(10); return;
      case 'j': case 'J': preview.seek(Math.max(0, state.playhead - 1)); return;
      case 'k': case 'K': preview.pause(); return;
      case 'l': case 'L': preview.play(); return;
      case 'f': case 'F': cycleFit(); return;
    }
  });
}

function cycleFit() {
  const clips = state.selection.size ? [...state.selection].map(getClip).filter(Boolean) : [];
  if (!clips.length) { toast(t('fit.needclip'), 'warn', 2000); return; }
  const order = FIT_MODES.map(f => f.id);
  // setClipFit() pushes history itself — no outer pushHistory, or the first
  // Ctrl+Z would undo an identical snapshot (a no-op step).
  for (const c of clips) {
    const idx = order.indexOf(c.fit || 'contain');
    const next = order[(idx + 1) % order.length];
    macro.setClipFit(c.id, next); // S54-B: rides the macro wrapper (captured while recording)
  }
  const first = clips[0];
  toast(t('fit.set', { mode: FIT_MODES.find(f => f.id === first.fit)?.label || first.fit }), 'info', 1800);
}

// ---------- menu events from the main process ----------
function wireMenus() {
  const map = {
    'menu:import': doImport,
    'menu:new': () => doNew(),
    'menu:openProject': doOpen,
    'menu:saveProject': doSave,
    'menu:saveProjectAs': doSaveAs,
    'menu:export': () => openExportModal(false),
    'menu:undo': () => undo(),
    'menu:redo': () => redo(),
    'menu:split': () => splitAtPlayhead(),
    'menu:delete': () => deleteSelectionRouted(), // S54-B: delete routing
    'menu:playPause': () => preview.togglePlay(),
    'menu:goStart': () => preview.stop(),
    'menu:goEnd': () => preview.seek(timelineDuration()),
    'menu:stepBack': () => preview.stepFrame(-1),
    'menu:stepFwd': () => preview.stepFrame(1),
    'menu:titleCard': openCardModal,
    'menu:montage': openMontage,
    'menu:marker': addMarkerAtPlayhead,
    'menu:brand': () => { switchTab('project'); toast(t('toast.brand.studio'), 'info', 2600); },
    'menu:safeZones': () => $('btn-safe').click(),
    'menu:welcome': openWelcome,
    'menu:help': openHelp,
    'menu:frame': saveFrame
  };
  for (const [channel, fn] of Object.entries(map)) {
    try { window.api.onMenu(channel, () => { fn(); }); } catch (e) { /* ignore unknown channels */ }
  }
}

// ---------- time display ----------
function wireTime() {
  const cur = $('time-current'), tot = $('time-total');
  const update = () => {
    if (cur) cur.textContent = fmtTC(state.playhead, state.project.fps);
    if (tot) tot.textContent = fmtTC(timelineDuration(), state.project.fps);
  };
  on('playhead', update);
  on('change', update);
  update();
}

// ---------- modal focus management (Sprint 19B a11y round 2) ----------
// Every dialog/overlay toggles its .hidden class from ~20 call sites. Rather
// than wiring each open/close pair, ONE MutationObserver watches the class
// attribute of every .modal/.overlay/#tour root: on open it records the
// element that had focus and moves focus into the dialog (an explicit
// [data-autofocus] target wins, else the first focusable control); on close
// it restores focus (the recorded element when still visible, else the
// next-open dialog, else the Import button). While any dialog is open, Tab is
// trapped inside the TOPMOST one. Esc already closes everything (wireKeys +
// wireWelcome); this manager handles the focus side of that sweep.
const FOCUSABLE_SELECTOR = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
const MODAL_ROOT_SELECTOR = '.modal, .overlay, #tour';
const modalFocusStack = []; // { root, restoreTo } - innermost dialog last

function focusablesIn(root) {
  return [...root.querySelectorAll(FOCUSABLE_SELECTOR)]
    .filter(el => el.getClientRects().length > 0);
}

function focusModalRoot(root) {
  if (!root || root.classList.contains('hidden')) return;
  const box = root.querySelector('.modal-box, .welcome-card, .tour-card') || root;
  let target = box.querySelector('[data-autofocus]');
  // the explicit target may itself be hidden (e.g. the bulk input in rate
  // mode) - fall through to the first visible control then
  if (target && !target.getClientRects().length) target = null;
  if (!target) {
    const els = focusablesIn(box);
    target = els.length ? els[0] : box;
  }
  if (target === box && !box.hasAttribute('tabindex')) box.setAttribute('tabindex', '-1');
  try { target.focus({ preventScroll: true }); } catch (e) { /* never block on focus */ }
}

function restoreModalFocus(entry) {
  // 1. the element that had focus when the dialog opened (still visible?),
  // 2. else the first control of the next-open dialog, 3. else a sane anchor.
  let target = null;
  if (entry.restoreTo && entry.restoreTo.isConnected && entry.restoreTo.getClientRects().length) target = entry.restoreTo;
  if (!target) {
    for (let i = modalFocusStack.length - 1; i >= 0 && !target; i--) {
      const els = focusablesIn(modalFocusStack[i].root);
      if (els.length) target = els[0];
    }
  }
  if (!target) target = $('btn-import') || document.body;
  try { target.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
}

function wireModalFocus() {
  const mo = new MutationObserver((records) => {
    for (const rec of records) {
      const el = rec.target;
      if (!el.matches(MODAL_ROOT_SELECTOR)) continue;
      const idx = modalFocusStack.findIndex(x => x.root === el);
      if (el.classList.contains('hidden')) {
        if (idx >= 0) {
          const [entry] = modalFocusStack.splice(idx, 1);
          restoreModalFocus(entry);
        }
      } else if (idx < 0) {
        const active = document.activeElement;
        modalFocusStack.push({
          root: el,
          restoreTo: (active && active !== document.body && active.isConnected) ? active : null
        });
        // next frame: layout has settled and the popIn animation started
        requestAnimationFrame(() => focusModalRoot(el));
      }
    }
  });
  for (const el of document.querySelectorAll(MODAL_ROOT_SELECTOR)) {
    mo.observe(el, { attributes: true, attributeFilter: ['class'] });
  }
  // Roots that are ALREADY visible when wiring join the stack as if they had
  // just opened: the start screen (#welcome) ships visible and boot() calls
  // openWelcome() after this runs, so the class never changes on first open.
  for (const el of document.querySelectorAll(MODAL_ROOT_SELECTOR)) {
    if (el.classList.contains('hidden')) continue;
    const active = document.activeElement;
    modalFocusStack.push({
      root: el,
      restoreTo: (active && active !== document.body && active.isConnected) ? active : null
    });
    requestAnimationFrame(() => focusModalRoot(el));
  }
  // Tab trap: keep focus inside the topmost open dialog.
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab' || !modalFocusStack.length) return;
    const top = modalFocusStack[modalFocusStack.length - 1];
    if (!top.root.isConnected || top.root.classList.contains('hidden')) return;
    const els = focusablesIn(top.root);
    if (!els.length) { e.preventDefault(); return; }
    const active = document.activeElement;
    const inside = top.root.contains(active);
    if (e.shiftKey) {
      if (!inside || active === els[0]) { e.preventDefault(); els[els.length - 1].focus(); }
    } else {
      if (!inside || active === els[els.length - 1]) { e.preventDefault(); els[0].focus(); }
    }
  }, true);
}

// ---------- context-menu keyboard access (Sprint 19B a11y round 2) ----------
// renderCtxMenu() (timeline.js - out of S19-B scope) builds plain divs.
// Instead of editing it, app.js upgrades every freshly rendered menu:
// role=menuitem + tabindex on the items (the root carries role=menu from
// index.html), Arrow/Home/End navigation, Enter/Space activation. Menus open
// on right-click (pointer modality), so focusing the first item is quiet -
// the :focus-visible ring only appears for keyboard input. Esc already hides
// the menu (wireKeys). Every menu-only action also has a documented route in
// the S19-B audit table (shortcut / panel equivalent / Help row).
function upgradeCtxMenu(menu) {
  const items = [...menu.querySelectorAll('.ctx-item')];
  for (const it of items) {
    it.setAttribute('role', 'menuitem');
    it.tabIndex = 0;
  }
  return items;
}

function wireCtxMenu() {
  const menu = $('ctxmenu');
  if (!menu) return;
  menu.addEventListener('keydown', (e) => {
    const items = [...menu.querySelectorAll('.ctx-item')];
    if (!items.length) return;
    const cur = items.indexOf(document.activeElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault(); e.stopPropagation();
      const d = e.key === 'ArrowDown' ? 1 : -1;
      const next = cur < 0 ? (d > 0 ? 0 : items.length - 1) : (cur + d + items.length) % items.length;
      items[next].focus();
    } else if (e.key === 'Home') {
      e.preventDefault(); e.stopPropagation(); items[0].focus();
    } else if (e.key === 'End') {
      e.preventDefault(); e.stopPropagation(); items[items.length - 1].focus();
    } else if ((e.key === 'Enter' || e.key === ' ') && cur >= 0) {
      e.preventDefault(); e.stopPropagation();
      items[cur].click();
    }
  });
  // upgrade + quiet first-item focus whenever a menu renders/opens
  new MutationObserver((records) => {
    for (const rec of records) {
      if (rec.target.classList.contains('hidden')) continue;
      const items = upgradeCtxMenu(rec.target);
      if (items.length && !rec.target.contains(document.activeElement)) {
        try { items[0].focus({ preventScroll: true }); } catch (e) { /* ignore */ }
      }
    }
  }).observe(menu, { attributes: true, attributeFilter: ['class'], childList: true });
}

// ---------- Sprint 54B (task-97): Macro recorder GUI ----------
// The Photoshop-"Actions"-style NLE surface (research N33) on top of the
// S54-A engine (renderer/js/macro.js - READ-ONLY this sprint). Three jobs:
//
//  1. WRAPPER ROUTING - while a recording session is active, the user's normal
//     editing actions ride the engine's strict wrappers (macro.addClipToTrack,
//     macro.setClipProp, ...), so every mutating call is captured as a JSON
//     op. Outside a session the wrappers are pure pass-throughs (store-
//     identical return values), so the routed call sites behave EXACTLY as
//     before - there is no isRecording() branch at the call sites.
//     ROUTED (user-initiated single-clip edits in this file):
//       - addMediaAtPlayhead / addMediaAtEnd (media double-click, context
//         menu, card buttons, drag-to-timeline) -> macro.addClipToTrack
//       - addKeyframesAtPlayhead (Ctrl+Shift+K)      -> macro.setClipProp('keyframes')
//       - pacingApplyZoomIn (pacing suggestion)      -> the bare setClipProp
//         commit (the S39-B golden pin owns that call shape) + a
//         macro.recordOp('setClipProp', ...) capture after the commit - the
//         engine's programmatic capture API, op-identical to a wrapper capture
//       - cycleFit (F)                               -> macro.setClipFit
//       - delete (toolbar btn / menu / Del / Backspace) -> deleteSelectionRouted:
//         single-selection deletes ride macro.deleteClip (the engine's
//         deterministic per-clip delete); multi-selection + transition-only
//         deletes keep the store's deleteSelection and are NOT captured
//       - trApplyDestructiveReplace (S47)            -> macro.replaceSegmentWithAudio
//     NOT captured (documented boundary - the engine's own scope guard):
//       - feature/bulk flows that compose several store calls or mutate
//         directly (VO/TTS/SFX placement, the montage + beat-montage music
//         beds, the beat-snap bulk move, dropBrollAt's post-place duration
//         trim, scene jump-cuts, the overlay/sponsor title patches, the
//         cut-in commit=false pair, the overdub overlay's direct-build
//         branch);
//       - the playhead/selection-driven APIs the engine deliberately
//         excludes (splitAtPlayhead, insertCard, rippleDelete, ...);
//       - every mutator call inside timeline.js / props.js (the canvas
//         context menus, the Properties panel, drag-move, the track-header
//         controls) - those modules import the store directly and are
//         outside this sprint's write scope.
//
//  2. THE MACRO CARD (Studio panel - SURFACE DECISION documented in
//     index.html): a recording session must stay visible while the user
//     edits, so a modal is wrong. ● Record (name dialog; the single selected
//     clip at start becomes the macro's ANCHOR - batch-apply retargets it),
//     ■ Stop (freeze + save to the library; an empty capture is never
//     saved), per-row ▶ Play (literal replay), ⧉ Batch (batch over the
//     selection), ✎ rename, 🗑 delete. The engine's refusal/rollback
//     messages surface as toasts - a refused replay NEVER half-applies (the
//     engine's two-tier atomicity: pre-pass refusal + exact rollback).
//
//  3. LIBRARY PERSISTENCE (documented choice): the house ui-prefs file
//     (userData/ui-prefs.json, 'macros' key) - the same app-level pattern as
//     smart albums / publish-pack presets / the export queue, NEVER inside
//     the .ncproj. Entry shape: { id, name, json } where json is the
//     engine's serializeMacro output; load validates every entry through
//     parseMacro and drops junk (the house lenient-read pattern). Cap:
//     MACROS_MAX - recording refuses to start on a full library.
//     Discard-mid-session (macro.resetRecording) is a ?dev=1 hook only: the
//     empty-capture guard already makes an accidental session harmless.

const MACROS_MAX = 64;
const MACRO_NAME_MAX_UI = 120; // mirrors macro.js MACRO_NAME_MAX (the engine enforces)

let macroLibrary = []; // [{ id, name, json, macro }] - oldest first, cap MACROS_MAX
let macroRecordingAnchor = null; // { clipId, label } snapshot taken at record start

async function loadMacroLibrary() {
  macroLibrary = [];
  let raw = [];
  try {
    const prefs = await readUiPrefs();
    raw = Array.isArray(prefs.macros) ? prefs.macros : [];
  } catch (e) { raw = []; } // first run / unreadable file: empty library
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const id = typeof entry.id === 'string' && entry.id ? entry.id : null;
    if (!id) continue;
    try {
      const m = macro.parseMacro(entry.json); // strict validation; junk drops (lenient read)
      const name = typeof entry.name === 'string' && entry.name.trim()
        ? entry.name.trim().slice(0, MACRO_NAME_MAX_UI)
        : m.name;
      macroLibrary.push({ id, name, json: typeof entry.json === 'string' ? entry.json : macro.serializeMacro(m), macro: m });
    } catch (e) { /* junk entry: dropped */ }
  }
  // cap: a hand-edited file may carry more - keep the newest MACROS_MAX
  if (macroLibrary.length > MACROS_MAX) macroLibrary = macroLibrary.slice(-MACROS_MAX);
}

async function persistMacroLibrary() {
  await writeUiPrefs({ macros: macroLibrary.map(e => ({ id: e.id, name: e.name, json: e.json })) });
}

function buildMacroRow(entry, recording) {
  const row = document.createElement('div');
  row.className = 'macro-row';
  row.setAttribute('role', 'listitem');

  const info = document.createElement('div');
  info.className = 'macro-row-info';
  const name = document.createElement('span');
  name.className = 'macro-row-name';
  name.textContent = entry.name;
  const meta = document.createElement('span');
  meta.className = 'macro-row-meta';
  meta.textContent = t('macro.row.actions', { n: entry.macro.ops.length });
  info.append(name, meta);
  if (entry.macro.anchor) {
    const badge = document.createElement('span');
    badge.className = 'macro-row-anchor';
    badge.textContent = '⚓';
    badge.title = t('macro.row.anchor.title');
    info.appendChild(badge);
  }

  const actions = document.createElement('div');
  actions.className = 'macro-row-actions';
  const mkBtn = (label, title, onClick, disabled) => {
    const b = document.createElement('button');
    b.className = 'mini';
    b.type = 'button';
    b.textContent = label;
    b.title = title;
    b.setAttribute('aria-label', title);
    b.disabled = !!disabled;
    b.addEventListener('click', onClick);
    return b;
  };
  // the engine refuses replay mid-session; the card disables + explains instead
  actions.appendChild(mkBtn(t('macro.play'), recording ? t('macro.replay.while.recording') : t('macro.play.title', { name: entry.name }), () => replayMacroLiteral(entry), recording));
  const hasAnchor = !!entry.macro.anchor;
  const hasTargets = state.selection.size > 0;
  const batchTitle = recording ? t('macro.replay.while.recording')
    : !hasAnchor ? t('macro.batch.noanchor')
      : !hasTargets ? t('macro.batch.needtarget')
        : t('macro.batch.title', { name: entry.name });
  actions.appendChild(mkBtn(t('macro.batch'), batchTitle, () => replayMacroBatch(entry), recording || !hasAnchor || !hasTargets));
  actions.appendChild(mkBtn('✎', t('macro.rename.title'), () => openRenameDialog('macro', { id: entry.id, name: entry.name }), recording));
  actions.appendChild(mkBtn('🗑', t('macro.delete.title'), () => deleteMacroEntry(entry.id), recording));

  row.append(info, actions);
  return row;
}

function renderMacroList() {
  const host = $('macro-list');
  const empty = $('macro-empty');
  if (!host || !empty) return;
  host.innerHTML = '';
  empty.classList.toggle('hidden', macroLibrary.length > 0);
  const recording = macro.isRecording();
  for (const entry of macroLibrary) host.appendChild(buildMacroRow(entry, recording));
  renderMacroCardState();
}

function renderMacroCardState() {
  const rec = $('macro-record');
  const stop = $('macro-stop');
  const el = $('macro-state');
  if (!rec || !stop || !el) return;
  const recording = macro.isRecording();
  rec.disabled = recording;
  rec.classList.toggle('recording', recording);
  rec.textContent = recording ? t('macro.recording.label') : t('macro.record');
  stop.classList.toggle('hidden', !recording);
  if (recording) {
    const ops = macro.recordingOps(); // deep-cloned live view; null never (session active)
    const n = ops ? ops.length : 0;
    el.textContent = t('macro.recording.count', { n }) + ' · ' + (macroRecordingAnchor ? t('macro.anchor.on') : t('macro.anchor.off'));
    el.classList.add('rec');
  } else {
    el.textContent = t('macro.idle', { n: macroLibrary.length });
    el.classList.remove('rec');
  }
}

function openMacroNameDialog() {
  if (macro.isRecording()) { toast(t('macro.already.recording'), 'warn'); return; }
  if (macroLibrary.length >= MACROS_MAX) { toast(t('macro.library.full', { max: MACROS_MAX }), 'warn', 5200); return; }
  openRenameDialog('macroNew', { id: 'macro-new', name: t('macro.name.default', { n: macroLibrary.length + 1 }) });
}

function beginMacroRecording(name) {
  // ANCHOR DECISION (documented): the single clip selected at record start
  // becomes the macro's anchor - batch-apply retargets it onto each selected
  // target clip (time params shift with each target). No selection -> no
  // anchor -> the ⧉ button explains itself on hover.
  const anchorClip = selectedClip(); // non-null ONLY for a single-clip selection
  try {
    macro.startRecording(name, anchorClip ? { anchorClipId: anchorClip.id } : {});
  } catch (e) {
    toast(t('macro.start.fail', { message: e.message }), 'bad', 5200);
    return;
  }
  macroRecordingAnchor = anchorClip
    ? { clipId: anchorClip.id, label: fmtTC(anchorClip.start, state.project.fps) }
    : null;
  renderMacroList();
  toast(t('macro.recording.started', { name }), 'info', 4200);
  setStatus(t('macro.recording.status', { name }));
}

function stopMacroRecording() {
  let m;
  try { m = macro.stopRecording(); } catch (e) { toast(t('macro.stop.fail', { message: e.message }), 'bad'); return; }
  macroRecordingAnchor = null;
  if (!m.ops.length) {
    // an accidental/empty capture never enters the library (the engine froze
    // the session already; the macro simply is not persisted)
    toast(t('macro.recording.empty'), 'warn', 4200);
    renderMacroList();
    return;
  }
  macroLibrary.push({ id: 'mx-' + uid(), name: m.name, json: macro.serializeMacro(m), macro: m });
  void persistMacroLibrary();
  renderMacroList();
  toast(t('macro.saved', { name: m.name, n: m.ops.length }), 'good', 4600);
  setStatus(t('macro.saved.status', { name: m.name }));
}

function replayMacroLiteral(entry) {
  if (macro.isRecording()) { toast(t('macro.replay.while.recording'), 'warn'); return; }
  try {
    const res = macro.replay(entry.macro); // literal: re-apply onto the current project
    toast(t('macro.replay.done', { name: entry.name, n: res.applied }), 'good', 5200);
    setStatus(t('macro.replay.done.status', { name: entry.name }));
  } catch (e) {
    // refusal/rollback: the engine message states the restore contract
    toast(t('macro.replay.fail', { message: e.message }), 'bad', 9000);
    setStatus(t('macro.replay.fail.status'));
  }
}

function replayMacroBatch(entry) {
  if (macro.isRecording()) { toast(t('macro.replay.while.recording'), 'warn'); return; }
  const targets = [...state.selection]; // the batch targets = the timeline selection
  if (!targets.length) { toast(t('macro.batch.needtarget'), 'warn'); return; }
  if (!entry.macro.anchor) { toast(t('macro.batch.noanchor'), 'warn', 5200); return; } // GUI guard; the engine refuses too
  try {
    const res = macro.replay(entry.macro, { mode: 'batch', targets });
    toast(t('macro.batch.done', { name: entry.name, n: res.applied, targets: targets.length }), 'good', 6000);
    setStatus(t('macro.batch.done.status', { name: entry.name, targets: targets.length }));
  } catch (e) {
    toast(t('macro.replay.fail', { message: e.message }), 'bad', 9000);
    setStatus(t('macro.replay.fail.status'));
  }
}

function renameMacroEntry(id, name) {
  const entry = macroLibrary.find(e => e.id === id);
  if (!entry) return;
  const clean = String(name || '').trim();
  if (!clean) { toast(t('rename.empty'), 'warn'); return; } // the dialog guards; belt-and-braces
  if (clean === entry.name) return;
  entry.name = clean.slice(0, MACRO_NAME_MAX_UI);
  try {
    // re-serialize under the new name (the engine owns the envelope)
    entry.json = macro.serializeMacro({ ...entry.macro, name: entry.name });
  } catch (e) {
    toast(t('macro.rename.fail', { message: e.message }), 'bad');
    return;
  }
  void persistMacroLibrary();
  renderMacroList();
  toast(t('macro.rename.done', { name: entry.name }), 'good');
}

function deleteMacroEntry(id) {
  // house pattern (deleteSmartAlbum): direct delete + toast, no confirm
  const idx = macroLibrary.findIndex(e => e.id === id);
  if (idx < 0) return;
  const [entry] = macroLibrary.splice(idx, 1);
  void persistMacroLibrary();
  renderMacroList();
  toast(t('macro.deleted', { name: entry.name }), 'info', 2200);
}

// S54-B delete routing: while a recording session is active, a single-clip
// delete rides macro.deleteClip (the engine's deterministic per-clip delete:
// clear + select + delete - captured). Everything else keeps the store's
// selection-driven deleteSelection and is NOT captured (documented boundary:
// multi-selection deletes + transition-only deletes).
function deleteSelectionRouted() {
  if (macro.isRecording()) {
    const sel = selectedClip(); // non-null ONLY for a single-clip selection
    if (sel) return macro.deleteClip(sel.id);
  }
  return deleteSelection();
}

function wireMacroRecorder() {
  const rec = $('macro-record');
  const stop = $('macro-stop');
  if (rec) rec.addEventListener('click', openMacroNameDialog);
  if (stop) stop.addEventListener('click', stopMacroRecording);
  // live op count while recording: every captured wrapper op rides a store
  // 'change' emit (the mutators emit per op), so the card re-reads the
  // session view then.
  on('change', () => { if (macro.isRecording()) renderMacroCardState(); });
  // batch targets = the timeline selection: keep the ⧉ buttons' enabled
  // state honest while the user selects/deselects clips.
  on('selection', () => { if ($('macro-list')) renderMacroList(); });
  renderMacroCardState();
}

// ---------- 📋 Project Template Library (Sprint 56B, task-99) ----------
// The GUI half of the S56-A project-template engine (renderer/js/projectTemplate.js,
// READ-ONLY this sprint): a TEMPLATE is the project STRUCTURE (track layout,
// format preset, effect defaults - mix / brand / subtitle style / chroma /
// titles / transitions / keyframes - the intro/title sequence and the
// media-bin organization) with every media FILE reference replaced by a
// placeholder. Templates never carry media bytes and never carry file paths.
//
//  1. PLACEMENT (house decision, documented): the TEMPLATE GALLERY rides the
//     Studio panel as a card (the S54-B macro-card / S40-B audio-chain card
//     precedent) - a saved template must stay one click away while the user
//     edits, which a modal would hide. 💾 Save as template (name + description
//     dialog - the S31-B/S37-B/S54-B runtime-dialog precedent) captures the
//     CURRENT project; every library row carries 📂 New (start a FRESH
//     project from the template) + 🗑 delete (the house direct pattern,
//     deleteMacroEntry: direct delete + toast, no confirm). The row preview =
//     name + description + the track/clip/bin summary.
//
//  2. PERSISTENCE (documented choice): <userData>/templates.json - a dedicated
//     file read/written through the EXISTING userData IPC (window.api.readProject
//     / writeProject, the same pair readUiPrefs/writeUiPrefs rides), so NO new
//     main.js/preload IPC was needed. Why a file and NOT a ui-prefs key (the
//     macro library's choice): a template carries FULL bin metadata (the whole
//     media inventory) and the engine's serializeLibrary/parseLibrary operate
//     on the whole file text; ui-prefs is read-modify-WHOLE-file on every
//     prefs write (locale, tour flag, queue, shortcuts...), so a large library
//     there would bloat every unrelated write. Write is STRICT
//     (serializeLibrary refuses a corrupt entry), read is LENIENT
//     (parseLibrary skips a bad entry with a warning - one corrupt template
//     never eats the library; an unreadable/missing file degrades to an empty
//     library, the readUiPrefs precedent).
//
//  3. THE RE-ID CAVEAT (documented boundary): applyTemplate emits deterministic
//     sequential ids (t1/c1/m1/mk1). That is safe ONLY for a FRESH project -
//     merging a template INTO an existing project would collide with the live
//     ids and need validate.js ensureId re-identification (the store has no
//     public merge API). "📂 New from template" therefore ALWAYS starts a
//     fresh project; merge-into-existing is OUT of scope (boundary).
//     Persistent unique template ids ACROSS saves are this GUI's job (the
//     engine header says so): the engine slugifies the name, so a collision
//     with an existing library entry gets a -2/-3 suffix here.
//
//  4. INSTALL DECISION (documented): the applied project CANNOT ride
//     deserialize() - validate.js normalizeProject DROPS media whose path is
//     not an absolute local path, and the template's placeholder media carry
//     path:'' ON PURPOSE (the relink marker). applyTemplate already validated
//     + normalized everything (validateTemplate is the single gate), so the
//     GUI installs directly: newProject() first (the store's own reset
//     contract - history, selection, playhead, proxies, dirty, currentFile),
//     then the state.project swap + the deserialize-shaped emit set.
//
//  5. RELINK HAND-OFF (documented): placeholder media ride the EXISTING S26-C
//     batch-relink dialog - openRelinkBatch gained a placeholder mode that
//     lists the path:'' media (same rows/pick/probe/relinkMediaBatch
//     machinery, ONE undo step); "📂 New" auto-opens it when the template
//     carried media.

const TEMPLATES_MAX = 64;           // mirrors MACROS_MAX (the macro-card precedent)
const TEMPLATE_NAME_MAX_UI = 120;   // mirrors macro.js MACRO_NAME_MAX (the engine caps names itself)
const TEMPLATE_DESC_MAX_UI = 500;   // UI sanity cap (the engine accepts any trimmed string)

let templateLibrary = null; // the parsed engine library { format, version, templates[] } or null (never loaded / unreadable)

let templateLibPath = null;
async function getTemplateLibraryPath() {
  if (!templateLibPath) {
    const ud = await window.api.userData();
    templateLibPath = ud + '\\templates.json';
  }
  return templateLibPath;
}

async function loadTemplateLibrary() {
  templateLibrary = null;
  try {
    const text = await window.api.readProject(await getTemplateLibraryPath());
    const res = projectTemplate.parseLibrary(text); // LENIENT read (the engine's split)
    if (res.ok) templateLibrary = res.library;
    // not ok (first run / bad JSON / bad shape): stays null = empty library
  } catch (e) {
    templateLibrary = null; // unreadable file: the library degrades to empty
  }
}

async function persistTemplateLibrary() {
  if (!templateLibrary) return;
  const res = projectTemplate.serializeLibrary(templateLibrary); // STRICT write
  if (!res.ok) {
    toast(t('template.save.fail', { message: res.errors.join(' ') }), 'bad', 6000);
    return;
  }
  try {
    await window.api.writeProject(await getTemplateLibraryPath(), res.json);
  } catch (e) {
    toast(t('template.save.fail', { message: e.message }), 'bad', 6000);
  }
}

function templateListEntries() {
  return templateLibrary && Array.isArray(templateLibrary.templates) ? templateLibrary.templates : [];
}

function findTemplateById(id) {
  return templateListEntries().find(x => x && x.id === id) || null;
}

// The row preview projection: the track/clip/bin summary. The engine's
// listLibrary gives the list projection (id/name/description/version) only -
// the COUNTS ride the template itself (the library is in memory, no second
// parse; listLibrary's junk tolerance already ran at parseLibrary time).
function templateSummary(tpl) {
  if (!tpl || typeof tpl !== 'object') return '';
  const tracks = Array.isArray(tpl.project && tpl.project.tracks) ? tpl.project.tracks : [];
  let clips = 0;
  for (const tr of tracks) clips += Array.isArray(tr.clips) ? tr.clips.length : 0;
  const media = Array.isArray(tpl.mediaBin && tpl.mediaBin.entries) ? tpl.mediaBin.entries.length : 0;
  return t('template.row.summary', { tracks: tracks.length, clips, media });
}

function buildTemplateRow(item, tpl) {
  const row = document.createElement('div');
  row.className = 'macro-row template-row';
  row.setAttribute('role', 'listitem'); // #template-list is role="list"

  const info = document.createElement('div');
  info.className = 'macro-row-info';
  const name = document.createElement('span');
  name.className = 'macro-row-name';
  name.textContent = item.name; // the engine's listLibrary projection (junk-tolerant)
  if (item.description) name.title = item.description;
  const summary = document.createElement('span');
  summary.className = 'macro-row-meta';
  summary.textContent = templateSummary(tpl);
  info.append(name, summary);
  if (item.description) {
    const desc = document.createElement('span');
    desc.className = 'template-row-desc';
    desc.textContent = item.description;
    info.appendChild(desc);
  }

  const actions = document.createElement('div');
  actions.className = 'macro-row-actions';
  const mkBtn = (label, title, onClick) => {
    const b = document.createElement('button');
    b.className = 'mini';
    b.type = 'button';
    b.textContent = label;
    b.title = title;
    b.setAttribute('aria-label', title);
    b.addEventListener('click', onClick);
    return b;
  };
  actions.appendChild(mkBtn(t('template.new'), t('template.new.title', { name: item.name }), () => newProjectFromTemplate(item.id)));
  actions.appendChild(mkBtn('🗑', t('template.delete.title', { name: item.name }), () => deleteTemplateEntry(item.id)));

  row.append(info, actions);
  return row;
}

function renderTemplateList() {
  const host = $('template-list');
  const empty = $('template-empty');
  const stateEl = $('template-state');
  if (!host || !empty) return;
  // the gallery list rides the engine's listLibrary projection
  const listRes = templateLibrary
    ? projectTemplate.listLibrary(templateLibrary)
    : { ok: true, items: [], warnings: [] }; // never loaded yet: empty gallery
  const items = listRes.ok && Array.isArray(listRes.items) ? listRes.items : [];
  const byId = new Map(templateListEntries().filter(x => x && typeof x.id === 'string').map(x => [x.id, x]));
  host.innerHTML = '';
  empty.classList.toggle('hidden', items.length > 0);
  for (const item of items) host.appendChild(buildTemplateRow(item, byId.get(item.id)));
  if (stateEl) stateEl.textContent = t('template.idle', { n: items.length });
}

// ---------- 💾 save as template (name + description dialog) ----------
let templateSaveDlg = null; // { root, title, closeBtn, nameInput, descInput, confirmBtn, cancelBtn }

function buildTemplateSaveDialog() {
  const root = document.createElement('div');
  root.id = 'template-save-modal';
  root.className = 'modal hidden';
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');

  const box = document.createElement('div');
  box.className = 'modal-box';

  const titleRow = document.createElement('div');
  titleRow.className = 'modal-title';
  const title = document.createElement('span');
  title.id = 'template-save-title';
  title.setAttribute('data-i18n', 'template.save.dialog.title');
  title.textContent = t('template.save.dialog.title');
  const closeBtn = document.createElement('button');
  closeBtn.id = 'template-save-close';
  closeBtn.className = 'mini close';
  closeBtn.type = 'button';
  closeBtn.textContent = '✕';
  closeBtn.setAttribute('data-i18n-aria', 'template.save.dialog.close.aria');
  closeBtn.setAttribute('data-i18n-title', 'template.save.dialog.close.title');
  closeBtn.setAttribute('aria-label', t('template.save.dialog.close.aria'));
  closeBtn.title = t('template.save.dialog.close.title');
  titleRow.append(title, closeBtn);

  const body = document.createElement('div');
  body.className = 'modal-body';
  // label.fld.wide + for= wiring: the existing .fld CSS styles the input, and
  // the label gives it an accessible name (the rename-dialog precedent).
  const nameLabel = document.createElement('label');
  nameLabel.className = 'fld wide';
  nameLabel.setAttribute('for', 'template-save-name');
  const nameText = document.createElement('span');
  nameText.setAttribute('data-i18n', 'template.name.label');
  nameText.textContent = t('template.name.label');
  const nameInput = document.createElement('input');
  nameInput.type = 'text';
  nameInput.id = 'template-save-name';
  nameInput.spellcheck = false;
  nameInput.maxLength = TEMPLATE_NAME_MAX_UI;
  nameInput.setAttribute('data-autofocus', '');
  nameLabel.append(nameText, nameInput);

  const descLabel = document.createElement('label');
  descLabel.className = 'fld wide';
  descLabel.setAttribute('for', 'template-save-desc');
  const descText = document.createElement('span');
  descText.setAttribute('data-i18n', 'template.desc.label');
  descText.textContent = t('template.desc.label');
  const descInput = document.createElement('input');
  descInput.type = 'text';
  descInput.id = 'template-save-desc';
  descInput.spellcheck = false;
  descInput.maxLength = TEMPLATE_DESC_MAX_UI;
  descLabel.append(descText, descInput);

  body.append(nameLabel, descLabel);

  const actions = document.createElement('div');
  actions.className = 'modal-actions';
  const cancelBtn = document.createElement('button');
  cancelBtn.id = 'template-save-cancel';
  cancelBtn.className = 'tbtn';
  cancelBtn.type = 'button';
  cancelBtn.setAttribute('data-i18n', 'template.save.cancel');
  cancelBtn.textContent = t('template.save.cancel');
  const confirmBtn = document.createElement('button');
  confirmBtn.id = 'template-save-confirm';
  confirmBtn.className = 'tbtn accent big';
  confirmBtn.type = 'button';
  confirmBtn.setAttribute('data-i18n', 'template.save.confirm');
  confirmBtn.textContent = t('template.save.confirm');
  actions.append(cancelBtn, confirmBtn);

  box.append(titleRow, body, actions);
  root.appendChild(box);
  document.body.appendChild(root);

  templateSaveDlg = { root, title, closeBtn, nameInput, descInput, confirmBtn, cancelBtn };

  closeBtn.addEventListener('click', closeTemplateSaveDialog);
  cancelBtn.addEventListener('click', closeTemplateSaveDialog);
  confirmBtn.addEventListener('click', applyTemplateSaveDialog);
  // The rename-dialog input precedent: keep global shortcuts - incl. Esc -
  // out of the inputs; Enter confirms, Escape cancels. Esc from the dialog's
  // buttons reaches the wireKeys sweep instead (which closes this dialog too).
  const onKey = (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); applyTemplateSaveDialog(); }
    else if (e.key === 'Escape') { e.preventDefault(); closeTemplateSaveDialog(); }
  };
  nameInput.addEventListener('keydown', onKey);
  descInput.addEventListener('keydown', onKey);
}

function openTemplateSaveDialog() {
  const d = templateSaveDlg;
  if (!d) return;
  if (templateListEntries().length >= TEMPLATES_MAX) {
    toast(t('template.library.full', { max: TEMPLATES_MAX }), 'warn', 5200);
    return;
  }
  // prefill the project name (extractTemplate falls back to it anyway)
  d.nameInput.value = state.project && typeof state.project.name === 'string' ? state.project.name : '';
  d.descInput.value = '';
  d.root.classList.remove('hidden');
  try { d.nameInput.focus({ preventScroll: true }); d.nameInput.select(); } catch (e) { /* never block on focus */ }
}

function closeTemplateSaveDialog() {
  if (!templateSaveDlg) return;
  templateSaveDlg.root.classList.add('hidden');
}

function applyTemplateSaveDialog() {
  const d = templateSaveDlg;
  if (!d) return;
  const name = String(d.nameInput.value == null ? '' : d.nameInput.value).trim();
  if (!name) { toast(t('template.name.empty'), 'warn'); return; } // keep the dialog open
  const description = String(d.descInput.value == null ? '' : d.descInput.value).trim();
  void saveTemplateFromProject(name, description);
}

async function saveTemplateFromProject(name, description) {
  if (templateListEntries().length >= TEMPLATES_MAX) {
    toast(t('template.library.full', { max: TEMPLATES_MAX }), 'warn', 5200);
    return false;
  }
  const res = projectTemplate.extractTemplate(state.project, { name, description });
  if (!res.template) {
    toast(t('template.extract.fail'), 'bad', 6000);
    return false;
  }
  // Persistent unique ids across saves (S56-B's documented job): the engine
  // slugifies the name; a collision with an existing entry gets -2/-3/...
  const used = new Set(templateListEntries().map(x => (x && typeof x.id === 'string') ? x.id : ''));
  let id = res.template.id;
  let n = 2;
  while (used.has(id)) id = `${res.template.id}-${n++}`;
  res.template.id = id; // the engine's output is a fresh object (non-mutating contract)
  const libRes = projectTemplate.createLibrary([...templateListEntries(), res.template]); // STRICT write
  if (!libRes.ok) {
    toast(t('template.save.fail', { message: libRes.errors.join(' ') }), 'bad', 6000);
    return false;
  }
  templateLibrary = libRes.library;
  await persistTemplateLibrary();
  closeTemplateSaveDialog();
  renderTemplateList();
  toast(t('template.saved', { name: res.template.name }), 'good', 5200);
  setStatus(t('template.saved.status', { name: res.template.name }));
  if (res.warnings.length) toast(t('template.save.warnings', { n: res.warnings.length }), 'warn', 6000);
  return true;
}

function deleteTemplateEntry(id) {
  // house pattern (deleteMacroEntry): direct delete + toast, no confirm
  if (!templateLibrary || !Array.isArray(templateLibrary.templates)) return;
  const idx = templateLibrary.templates.findIndex(x => x && x.id === id);
  if (idx < 0) return;
  const [entry] = templateLibrary.templates.splice(idx, 1);
  void persistTemplateLibrary();
  renderTemplateList();
  toast(t('template.deleted', { name: entry.name }), 'info', 2200);
}

// ---------- 📂 new from template (fresh install + relink hand-off) ----------

// The placeholder-media rows for the S26-C batch-relink dialog: every media
// entry whose path is empty (the template relink marker), with its clip count
// (the disk report's {mediaId, name, clipCount} row shape).
function templatePlaceholderRows() {
  const rows = [];
  if (!state.project || !Array.isArray(state.project.media)) return rows;
  const tracks = Array.isArray(state.project.tracks) ? state.project.tracks : [];
  for (const m of state.project.media) {
    if (!m || (typeof m.path === 'string' && m.path)) continue; // placeholders ONLY (path:'')
    let clipCount = 0;
    for (const tr of tracks) {
      for (const c of Array.isArray(tr.clips) ? tr.clips : []) {
        if (c.mediaId === m.id) clipCount++;
      }
    }
    rows.push({ mediaId: m.id, name: m.name, clipCount });
  }
  return rows;
}

// INSTALL DECISION (documented above): the applied project is installed
// directly - newProject() carries the store reset contract, then the
// state.project swap + the deserialize-shaped emit set. deserialize() itself
// would DROP the path:'' placeholder media (validate.js needs absolute paths).
function installTemplateProject(project, warnings) {
  newProject(); // history / selection / playhead / proxies / dirty / currentFile reset
  state.project = project; // already validated + normalized by the engine (validateTemplate gate)
  state.lastWarnings = Array.isArray(warnings) ? warnings.slice() : [];
  emit('change'); emit('selection'); emit('playhead'); emit('media'); emit('preset');
  if (state.lastWarnings.length) emit('warnings', state.lastWarnings);
}

function newProjectFromTemplate(id) {
  const tpl = findTemplateById(id);
  if (!tpl) return;
  if (state.dirty && !confirm(t('proj.unsaved'))) return; // the doNew precedent
  const res = projectTemplate.applyTemplate(tpl); // validates first; refuses, never half-applies
  if (!res.ok) {
    toast(t('template.apply.fail', { message: res.errors.join(' ') }), 'bad', 9000);
    return;
  }
  installTemplateProject(res.project, res.warnings);
  // the doNew session-cache resets (the caches are session-local to the OLD project)
  clearSceneData();
  clearWordAudioCache();
  clearBeatGrids();
  clearPacing();
  acbResetSession();
  clearAutosavePointer(); // a fresh project must never offer the old autosave back
  dkResetSession(); // Sprint 62B: the ducking editor session is session-local to the old project too
  arpResetSession(); // Sprint 63B: the repair editor session is session-local to the old project too
  mstResetSession(); // Sprint 64B: the mastering editor session is session-local to the old project too
  renderMediaBin();
  renderBrandPicker();
  renderStudio();
  renderSubs();
  updateTitle();
  refreshPreviewEmpty();
  setStatus(t('template.new.status', { name: res.project.name }));
  toast(t('template.new.done', { name: tpl.name }), 'good', 5200);
  // RELINK HAND-OFF: the template's placeholder media ride the S26-C
  // batch-relink wizard (placeholder mode lists them; ONE undo step).
  const ph = templatePlaceholderRows().length;
  if (ph) {
    toast(t('template.relink.prompt', { n: ph }), 'info', 6200);
    void openRelinkBatch();
  }
}

function wireTemplateLibrary() {
  buildTemplateSaveDialog(); // BEFORE wireModalFocus() in boot() - S19-B adoption
  const save = $('template-save');
  if (save) save.addEventListener('click', openTemplateSaveDialog);
}

// ---------- Sprint 58B (task-101): AUTOMATION CHAINS GUI ----------
// The GUI half of the S58-A automation-chains engine (renderer/js/chain.js,
// READ-ONLY this sprint): a CHAIN is an ordered recipe/preset workflow the
// engine composes (chainToPatch) into a frozen, deterministic patch
// { ops: [{step, op, args}], plan: [per-step preview] } - DATA only; the
// engine NEVER touches the store. This section owns the three jobs the
// engine header hands to S58-B.
//
//  1. PLACEMENT (house decision, documented): the CHAIN LIBRARY rides the
//     Studio panel as a card (the S54-B macro-card / S56-B template-card
//     precedent) - a saved chain stays one click away while the user edits.
//     The CHAIN BUILDER rides a modal dialog (the S55-B/S57-B dialog
//     precedent): authoring is a focused session (step list + params +
//     preview), not a persistent panel; #chain-modal follows
//     #batchrender-modal in index.html and its two-pane body mirrors the
//     S57-B run-plan pane (builder left, patch preview right).
//
//  2. ONE UNDO SCOPE (deliverable 1): APPLY wraps the whole run in ONE
//     pushHistory() (the S22/S47 bulk precedent) and feeds patch.ops through
//     recipes.js executeRecipe(projectApi, recipe) - patch.ops wrapped in the
//     recipe envelope - with a GUI projectApi whose run(op, args) is
//     chainRunOp, the live applier below. The applier surface is
//     HISTORY-FREE by contract: every op either rides a commit=false store
//     mutator (props/mix/brand) or mutates state.project directly under the
//     single history entry (the applyAutoCutPlan / S33-B multicam rebuild
//     pattern - no per-mutator pushHistory). A failing op therefore cannot
//     leave a partial undo stack: the refusal path undoes the ONE entry and
//     restores the pre-apply snapshot exactly (the macro.js rollback
//     contract; the future-stack residue is harmless - the next edit clears
//     it, pushHistory empties the future stack).
//
//  3. ABORT POLICY SURFACED (FAILING_STEP_POLICY='abort'): the composed patch
//     is previewed BEFORE applying (chainToPatch -> per-step plan + ops);
//     ok:false refuses the WHOLE chain - the failedStep + errors surface
//     (role="alert" banner, the #br-cycle-error precedent) and APPLY stays
//     disabled. Mid-apply divergence (a well-formed op that no longer matches
//     state) rolls back exactly - nothing half-applies. The ops the live
//     applier cannot run (the documented boundary below) refuse the WHOLE
//     chain BEFORE the first mutation - abort-consistent.
//
// ----------------------- THE APPLIER SURFACE (documented) ---------------------
//  RUNNABLE (chainRunOp, history-free): preset, import, add, split, trim,
//    move, props, transition, delete, subtitle-add, subtitle-import,
//    subtitle-style, marker, brand, mix - each mirrors the CLI's
//    runRecipeStep contract onto the live store (the S55-B batchPropsFanout
//    field-map precedent for props; the recipeSubtitleStyleStep style-patch
//    contract for subtitle-style; the store's own mutator bodies for the
//    timeline surgery - mirrored WITHOUT their per-mutator pushHistory).
//  UNSUPPORTED (refused before ANY mutation, CHAIN_UNSUPPORTED_OPS):
//    autocut / filler-clean / shorts-materialize (their appliers own their
//    own history contract + the ffmpeg/transcript/plan pipelines), and
//    cover-generate / broll-suggest (read-only DELIVERABLE ops - they never
//    write the project; the CLI returns data, a chain step has no project
//    effect). A chain carrying any of them is refused WHOLE; the preview
//    flags the offending steps and APPLY explains itself.
//  NOOP (template-insert / scenes-info): executeRecipe skips them before
//    projectApi.run (the engine's own v1-placeholder warnings ride).
//
// PERSISTENCE (documented choice): <userData>/chains.json - a dedicated file
// read/written through the EXISTING userData IPC (window.api.readProject/
// writeProject, the same pair the S56-B template library rides), so NO new
// main.js/preload IPC was needed. Same rationale as templates.json: the
// engine's serializeChainLibrary/deserializeChainLibrary operate on the whole
// file text (ALL-OR-NOTHING), while ui-prefs is read-modify-WHOLE-file on
// every unrelated prefs write. Write is STRICT (serializeChainLibrary refuses
// a junk entry - the write never happens); read degrades an unreadable/
// missing/corrupt file to an EMPTY library (the engine never half-loads - one
// bad entry refuses the whole library, exactly as documented).

const CHAINS_MAX = 64;           // mirrors TEMPLATES_MAX / MACROS_MAX (the card precedents)
const CHAIN_NAME_MAX_UI = 120;   // mirrors CHAIN_LIMITS.name (the engine caps names itself)
const CHAIN_DESC_MAX_UI = 500;   // mirrors CHAIN_LIMITS.description

// The ops the live GUI applier cannot run inside the ONE undo scope
// (documented boundary - a chain carrying any of them refuses WHOLE).
const CHAIN_UNSUPPORTED_OPS = [
  'autocut', 'filler-clean', 'shorts-materialize',
  'cover-generate', 'broll-suggest'
];

// ---------- library state + persistence (chains.json via the userData IPC) ----------
let chainLibrary = null; // { name: chain } map (mutable shell over the engine's frozen entries) or null (never loaded / unreadable)

let chainLibPath = null;
async function getChainLibraryPath() {
  if (!chainLibPath) {
    const ud = await window.api.userData();
    chainLibPath = ud + '\\chains.json';
  }
  return chainLibPath;
}

async function loadChainLibrary() {
  chainLibrary = null;
  try {
    const text = await window.api.readProject(await getChainLibraryPath());
    // ALL-OR-NOTHING (the engine contract): one bad entry throws and the whole
    // library refuses - the catch degrades to EMPTY (the templates.json
    // precedent: an unreadable/missing file never blocks boot).
    chainLibrary = Object.assign({}, chainEngine.deserializeChainLibrary(text));
  } catch (e) {
    chainLibrary = {}; // unreadable/missing/corrupt file: the library degrades to empty
  }
}

async function persistChainLibrary() {
  if (!chainLibrary) return false;
  let json;
  try {
    json = chainEngine.serializeChainLibrary(chainLibrary); // STRICT write (refuses a junk entry)
  } catch (e) {
    toast(t('chain.save.fail', { message: (e && e.message) || String(e) }), 'bad', 6000);
    return false;
  }
  try {
    await window.api.writeProject(await getChainLibraryPath(), json);
    return true;
  } catch (e) {
    toast(t('chain.save.fail', { message: (e && e.message) || String(e) }), 'bad', 6000);
    return false;
  }
}

function chainListEntries() {
  return chainLibrary && typeof chainLibrary === 'object'
    ? Object.entries(chainLibrary).sort((a, b) => a[0].localeCompare(b[0]))
    : [];
}

// The expanded-op count for the row preview (recipe steps fan out; a preset
// step is ONE op - the engine's expansion contract, counted locally).
function chainOpCount(chainDoc) {
  let n = 0;
  const steps = chainDoc && Array.isArray(chainDoc.steps) ? chainDoc.steps : [];
  for (const s of steps) {
    if (s && s.recipeId !== undefined) {
      const rec = BUILTIN_RECIPES[s.recipeId];
      n += (rec && Array.isArray(rec.steps) ? rec.steps.length : 1);
    } else {
      n += 1;
    }
  }
  return n;
}

function buildChainRow(name, chainDoc) {
  const row = document.createElement('div');
  row.className = 'macro-row chain-row';
  row.setAttribute('role', 'listitem'); // #chain-list is role="list"

  const summary = chainEngine.chainSummary(chainDoc);
  const info = document.createElement('div');
  info.className = 'macro-row-info';
  const nameEl = document.createElement('span');
  nameEl.className = 'macro-row-name';
  nameEl.textContent = name;
  const meta = document.createElement('span');
  meta.className = 'macro-row-meta';
  meta.textContent = t('chain.row.summary', { steps: summary.steps, ops: chainOpCount(chainDoc) });
  info.append(nameEl, meta);
  if (summary.description) {
    const desc = document.createElement('span');
    desc.className = 'template-row-desc'; // the S56-B description line chrome
    desc.textContent = summary.description;
    info.appendChild(desc);
  }

  const actions = document.createElement('div');
  actions.className = 'macro-row-actions';
  const mkBtn = (label, title, onClick) => {
    const b = document.createElement('button');
    b.className = 'mini';
    b.type = 'button';
    b.textContent = label;
    b.title = title;
    b.setAttribute('aria-label', title);
    b.addEventListener('click', onClick);
    return b;
  };
  // ▶ Load opens the BUILDER with the chain loaded (the authoring surface);
  // ✎ rename + 🗑 delete follow the house direct pattern (deleteMacroEntry:
  // direct delete + toast, no confirm).
  actions.appendChild(mkBtn(t('chain.load'), t('chain.load.title', { name }), () => openChainBuilder(chainDoc)));
  actions.appendChild(mkBtn('✎', t('chain.rename.title', { name }), () => openRenameDialog('chain', { id: name, name })));
  actions.appendChild(mkBtn('🗑', t('chain.delete.title', { name }), () => deleteChainEntry(name)));

  row.append(info, actions);
  return row;
}

function renderChainList() {
  const host = $('chain-list');
  const empty = $('chain-empty');
  const stateEl = $('chain-state');
  if (!host || !empty) return;
  const entries = chainListEntries();
  host.innerHTML = '';
  empty.classList.toggle('hidden', entries.length > 0);
  for (const [name, chainDoc] of entries) host.appendChild(buildChainRow(name, chainDoc));
  if (stateEl) stateEl.textContent = t('chain.idle', { n: entries.length });
}

function renameChainEntry(oldName, name) {
  if (!chainLibrary || typeof chainLibrary !== 'object') return;
  const clean = String(name || '').trim().slice(0, CHAIN_NAME_MAX_UI);
  if (!clean) { toast(t('rename.empty'), 'warn'); return; } // the dialog guards; belt-and-braces
  if (clean === oldName) return;
  if (Object.hasOwn(chainLibrary, clean)) {
    toast(t('chain.rename.exists', { name: clean }), 'warn', 5200);
    return;
  }
  const chainDoc = chainLibrary[oldName];
  if (!chainDoc) return;
  delete chainLibrary[oldName];
  // the library key IS the name (serializeChainLibrary keys entries by name);
  // the chain's own name field follows so the two never drift.
  chainLibrary[clean] = chainDoc.name === clean ? chainDoc : { ...chainDoc, name: clean };
  void persistChainLibrary();
  renderChainList();
  toast(t('chain.rename.done', { name: clean }), 'good');
}

function deleteChainEntry(name) {
  // house pattern (deleteMacroEntry): direct delete + toast, no confirm
  if (!chainLibrary || !Object.hasOwn(chainLibrary, name)) return;
  delete chainLibrary[name];
  void persistChainLibrary();
  renderChainList();
  toast(t('chain.deleted', { name }), 'info', 2200);
}

// ---------- the chain builder dialog (step list + params + patch preview) ----------
// Session state: cbSteps = [{ kind: 'recipe'|'preset', id, rows: [{op,key,value}] (recipe
// param overrides), pw/ph/pf: string (preset width/height/fps overrides) }];
// cbLastPatch = the last chainToPatch verdict (preview + dev hook).
let cbSteps = [];
let cbLastPatch = null;
let cbCanBuild = false;   // the current builder state builds a valid chain
let cbApplying = false;   // the in-flight guard (house pattern)

// A param override value rides as editable TEXT; the engine takes JSON values
// (numbers/booleans/strings). Parse: JSON when it parses (5, true, "x"), else
// the raw string (abc). Blank stays '' (the applier skips empty strings only
// where the store allows - buildChain/validateChain own the arg contract).
function cbParseValue(text) {
  const s = String(text == null ? '' : text).trim();
  if (!s) return '';
  try { return JSON.parse(s); } catch { return s; }
}
function cbParamToText(v) {
  return typeof v === 'string' ? v : JSON.stringify(v);
}

function cbStepSourceLabel(kind, id) {
  if (kind === 'preset') return dataLabel('preset', id, 'label', id);
  const rec = BUILTIN_RECIPES[id];
  return rec && rec.name ? rec.name : id; // recipe names are the records' own product strings (the bsSources precedent)
}

function cbRenderStepParams(host, step) {
  const wrap = document.createElement('div');
  wrap.className = 'cb-step-params';
  if (step.kind === 'preset') {
    // preset params: width/height/fps overrides (blank = the preset default)
    const row = document.createElement('div');
    row.className = 'cb-preset-row';
    const preset = getPreset(step.id);
    const mk = (key, ariaKey, ph) => {
      const input = document.createElement('input');
      input.type = 'number';
      input.className = 'cb-preset-input';
      input.setAttribute('aria-label', t(ariaKey));
      input.title = t(ariaKey);
      input.placeholder = ph;
      input.value = step[key] || '';
      input.addEventListener('input', () => { step[key] = input.value; cbRecompute(); });
      return input;
    };
    row.append(
      mk('pw', 'chain.params.width.aria', preset ? String(preset.width) : 'w'),
      mk('ph', 'chain.params.height.aria', preset ? String(preset.height) : 'h'),
      mk('pf', 'chain.params.fps.aria', preset && preset.fps > 0 ? String(preset.fps) : 'fps')
    );
    wrap.appendChild(row);
  } else {
    // recipe params: op-keyed arg-override rows (the engine's params contract)
    const rec = BUILTIN_RECIPES[step.id];
    const opNames = [...new Set(
      (rec && Array.isArray(rec.steps) ? rec.steps : [])
        .map(s => (s && typeof s.op === 'string') ? s.op : '')
        .filter(op => op)
    )];
    const head = document.createElement('div');
    head.className = 'cb-params-head';
    const headLabel = document.createElement('span');
    headLabel.className = 'cb-params-label';
    headLabel.textContent = t('chain.params.head');
    const addBtn = document.createElement('button');
    addBtn.className = 'mini';
    addBtn.type = 'button';
    addBtn.textContent = t('chain.params.add');
    addBtn.title = t('chain.params.add.title');
    addBtn.addEventListener('click', () => {
      step.rows.push({ op: opNames[0] || '', key: '', value: '' });
      renderChainSteps();
      cbRecompute();
    });
    head.append(headLabel, addBtn);
    wrap.appendChild(head);
    step.rows.forEach((r, ri) => {
      const prow = document.createElement('div');
      prow.className = 'cb-param-row';
      const opSel = document.createElement('select');
      opSel.className = 'cb-param-op';
      opSel.setAttribute('aria-label', t('chain.params.op.aria', { n: ri + 1 }));
      for (const op of opNames) {
        const o = document.createElement('option');
        o.value = op;
        o.textContent = op;
        opSel.appendChild(o);
      }
      opSel.value = opNames.includes(r.op) ? r.op : (opNames[0] || '');
      r.op = opSel.value;
      opSel.addEventListener('change', () => { r.op = opSel.value; cbRecompute(); });
      const keyInput = document.createElement('input');
      keyInput.type = 'text';
      keyInput.className = 'cb-param-key';
      keyInput.spellcheck = false;
      keyInput.placeholder = t('chain.params.key.ph');
      // S59 (task-102): the key input had been borrowing op.aria's name -
      // two controls in one row sharing an accessible name (a11y round 4)
      keyInput.setAttribute('aria-label', t('chain.params.key.aria', { n: ri + 1 }));
      keyInput.value = r.key || '';
      keyInput.addEventListener('input', () => { r.key = keyInput.value; cbRecompute(); });
      const valInput = document.createElement('input');
      valInput.type = 'text';
      valInput.className = 'cb-param-value';
      valInput.spellcheck = false;
      valInput.placeholder = t('chain.params.value.ph');
      valInput.setAttribute('aria-label', t('chain.params.value.aria', { n: ri + 1 }));
      valInput.value = cbParamToText(r.value === undefined ? '' : r.value);
      valInput.addEventListener('input', () => { r.value = valInput.value; cbRecompute(); });
      const delBtn = document.createElement('button');
      delBtn.className = 'mini';
      delBtn.type = 'button';
      delBtn.textContent = '🗑';
      delBtn.title = t('chain.params.remove.title');
      delBtn.setAttribute('aria-label', t('chain.params.remove.title'));
      delBtn.addEventListener('click', () => {
        step.rows.splice(ri, 1);
        renderChainSteps();
        cbRecompute();
      });
      prow.append(opSel, keyInput, valInput, delBtn);
      wrap.appendChild(prow);
    });
  }
  host.appendChild(wrap);
}

function renderChainSteps() {
  const host = $('cb-steps');
  const empty = $('cb-steps-empty');
  const count = $('cb-step-count');
  if (!host || !empty) return;
  host.innerHTML = '';
  empty.classList.toggle('hidden', cbSteps.length > 0);
  if (count) count.textContent = t('chain.step.count', { n: cbSteps.length });
  cbSteps.forEach((step, i) => {
    const row = document.createElement('div');
    row.className = 'cb-step-row';
    row.setAttribute('role', 'listitem'); // #cb-steps is role="list"

    const head = document.createElement('div');
    head.className = 'cb-step-head';
    const badge = document.createElement('span');
    badge.className = 'bt-preview-order'; // the S55-B/S57-B seq badge chrome
    badge.textContent = String(i + 1);
    const sel = document.createElement('select');
    sel.className = 'cb-step-select';
    sel.setAttribute('aria-label', t('chain.step.select.aria', { n: i + 1 }));
    const gRec = document.createElement('optgroup');
    gRec.label = t('chain.step.recipe.group');
    const gPre = document.createElement('optgroup');
    gPre.label = t('chain.step.preset.group');
    for (const [rid] of Object.entries(BUILTIN_RECIPES)) {
      const o = document.createElement('option');
      o.value = 'rec:' + rid;
      o.textContent = cbStepSourceLabel('recipe', rid);
      gRec.appendChild(o);
    }
    for (const pid of PRESET_IDS) {
      const o = document.createElement('option');
      o.value = 'pre:' + pid;
      o.textContent = cbStepSourceLabel('preset', pid);
      gPre.appendChild(o);
    }
    sel.append(gRec, gPre);
    sel.value = (step.kind === 'preset' ? 'pre:' : 'rec:') + step.id;
    sel.addEventListener('change', () => {
      const ci = sel.value.indexOf(':');
      const kind = sel.value.slice(0, ci) === 'pre' ? 'preset' : 'recipe';
      const id = sel.value.slice(ci + 1);
      if (step.kind === kind && step.id === id) return;
      step.kind = kind;
      step.id = id;
      step.rows = []; // the override rows belong to the previous recipe's op set
      step.pw = ''; step.ph = ''; step.pf = '';
      renderChainSteps();
      cbRecompute();
    });
    const mkBtn = (label, title, onClick, disabled) => {
      const b = document.createElement('button');
      b.className = 'mini';
      b.type = 'button';
      b.textContent = label;
      b.title = title;
      b.setAttribute('aria-label', title);
      b.disabled = !!disabled;
      b.addEventListener('click', onClick);
      return b;
    };
    head.append(
      badge, sel,
      mkBtn('▲', t('chain.step.up.title', { n: i + 1 }), () => cbMoveStep(i, -1), i === 0),
      mkBtn('▼', t('chain.step.down.title', { n: i + 1 }), () => cbMoveStep(i, 1), i === cbSteps.length - 1),
      mkBtn('🗑', t('chain.step.remove.title', { n: i + 1 }), () => cbRemoveStep(i))
    );
    row.append(head);
    cbRenderStepParams(row, step);
    host.appendChild(row);
  });
}

function cbAddStep() {
  if (cbSteps.length >= chainEngine.CHAIN_LIMITS.steps) {
    toast(t('chain.steps.full', { max: chainEngine.CHAIN_LIMITS.steps }), 'warn', 5200);
    return;
  }
  const firstRecipe = Object.keys(BUILTIN_RECIPES)[0] || '';
  cbSteps.push({ kind: 'recipe', id: firstRecipe, rows: [], pw: '', ph: '', pf: '' });
  renderChainSteps();
  cbRecompute();
}

function cbRemoveStep(i) {
  cbSteps.splice(i, 1);
  renderChainSteps();
  cbRecompute();
}

function cbMoveStep(i, delta) {
  const j = i + delta;
  if (j < 0 || j >= cbSteps.length) return;
  const [step] = cbSteps.splice(i, 1);
  cbSteps.splice(j, 0, step);
  renderChainSteps();
  cbRecompute();
}

// The builder state -> the engine chain. THROWS on junk (buildChain is the
// strict constructor surface - the caller renders the message).
function cbBuildChain() {
  const steps = cbSteps.map(s => {
    const step = {};
    if (s.kind === 'preset') {
      step.presetId = s.id;
      const params = {};
      if (String(s.pw || '').trim()) params.width = Number(s.pw);
      if (String(s.ph || '').trim()) params.height = Number(s.ph);
      if (String(s.pf || '').trim()) params.fps = Number(s.pf);
      if (Object.keys(params).length) step.params = params;
    } else {
      step.recipeId = s.id;
      const params = {};
      for (const r of s.rows) {
        const op = String(r.op || '');
        const key = String(r.key || '').trim();
        if (!op || !key) continue; // blank rows drop out (the engine owns the value contract)
        if (!params[op]) params[op] = {};
        params[op][key] = cbParseValue(r.value);
      }
      if (Object.keys(params).length) step.params = params;
    }
    return step;
  });
  const nameEl = $('cb-name');
  const descEl = $('cb-desc');
  const name = nameEl ? String(nameEl.value || '').trim() : '';
  const description = descEl ? String(descEl.value || '').trim() : '';
  const opts = {};
  if (name) opts.name = name;
  if (description) opts.description = description;
  return chainEngine.buildChain(steps, opts);
}

// The unsupported-op verdict for a composed patch (the documented boundary):
// the distinct op ids the live applier cannot run, in patch order.
function chainUnsupportedOps(patch) {
  const ops = patch && Array.isArray(patch.ops) ? patch.ops : [];
  const out = [];
  for (const o of ops) {
    if (o && CHAIN_UNSUPPORTED_OPS.includes(o.op) && !out.includes(o.op)) out.push(o.op);
  }
  return out;
}

function cbWarnLine(host, text) {
  const line = document.createElement('div');
  line.className = 'cb-warn-line';
  line.textContent = text;
  host.appendChild(line);
}

// Live recompute: build -> compose -> preview (the S55-B bsRecompute pattern).
// Every builder mutation (name/description/steps/params/kind) rides here.
function cbRecompute() {
  const metaEl = $('cb-preview-meta');
  const errEl = $('cb-preview-error');
  const planHost = $('cb-plan');
  const opsHost = $('cb-ops');
  const warnHost = $('cb-warnings');
  if (!metaEl || !planHost || !opsHost) return;
  planHost.innerHTML = '';
  opsHost.innerHTML = '';
  if (warnHost) warnHost.innerHTML = '';
  if (errEl) { errEl.classList.add('hidden'); errEl.textContent = ''; }
  cbCanBuild = false;
  let res = null;
  try {
    const chain = cbBuildChain();
    cbCanBuild = true;
    // The default registry = BUILTIN_RECIPES (the GUI has no user-recipe
    // surface; the engine's opts.recipes injection stays available).
    res = chainEngine.chainToPatch(chain, state.project);
  } catch (e) {
    cbLastPatch = null;
    metaEl.textContent = '';
    if (errEl) {
      errEl.textContent = t('chain.build.fail', { message: (e && e.message) || String(e) });
      errEl.classList.remove('hidden');
    }
    cbWarnLine(opsHost, t('chain.ops.empty'));
    cbUpdateApplyState();
    return;
  }
  cbLastPatch = res;
  const patch = res.ok ? res.patch : null;
  const unsupported = patch ? chainUnsupportedOps(patch) : [];
  if (metaEl) {
    metaEl.textContent = patch
      ? t('chain.preview.meta', { steps: patch.stepCount, ops: patch.ops.length, policy: patch.policy })
      : '';
  }
  if (!res.ok) {
    // ABORT policy surfaced (deliverable 1): the engine's errors name every
    // failed step ("step N ..."); the banner refuses the whole chain.
    if (errEl) {
      errEl.textContent = t('chain.preview.refused', { errors: res.errors.join(' · ') });
      errEl.classList.remove('hidden');
    }
    cbWarnLine(opsHost, t('chain.ops.empty'));
  } else {
    // The per-step plan preview (the engine's plan: kind/ref/name/opNames/overrides)
    for (const p of patch.plan) {
      const row = document.createElement('div');
      const stepBad = Array.isArray(p.opNames) && p.opNames.some(op => CHAIN_UNSUPPORTED_OPS.includes(op));
      row.className = 'cb-plan-row' + (stepBad ? ' bad' : '');
      if (stepBad) row.title = t('chain.plan.unsupported.title');
      const badge = document.createElement('span');
      badge.className = 'bt-preview-order';
      badge.textContent = String(p.index + 1);
      const kind = document.createElement('span');
      kind.className = 'bt-preview-chip';
      kind.textContent = p.kind === 'preset' ? t('chain.plan.kind.preset') : t('chain.plan.kind.recipe');
      const ref = document.createElement('span');
      ref.className = 'cb-plan-ref';
      ref.textContent = p.ref;
      if (p.name && p.name !== p.ref) ref.title = p.name;
      const chips = document.createElement('span');
      chips.className = 'bt-preview-chips';
      for (const op of (Array.isArray(p.opNames) ? p.opNames : [])) {
        const chip = document.createElement('span');
        chip.className = 'bt-preview-chip' + (CHAIN_UNSUPPORTED_OPS.includes(op) ? ' cb-chip-bad' : '');
        chip.textContent = op;
        chips.appendChild(chip);
      }
      if (p.overrides) {
        const chip = document.createElement('span');
        chip.className = 'bt-preview-chip bt-preview-param';
        chip.textContent = t('chain.plan.overrides', { n: p.overrides });
        chips.appendChild(chip);
      }
      row.append(badge, kind, ref, chips);
      planHost.appendChild(row);
    }
    // The composed op list (patch.ops - the exact data APPLY feeds executeRecipe)
    for (const o of patch.ops) {
      const row = document.createElement('div');
      row.className = 'cb-op-row';
      const badge = document.createElement('span');
      badge.className = 'cb-op-step';
      badge.textContent = '#' + (o.step + 1);
      const code = document.createElement('code');
      code.textContent = o.op;
      const args = document.createElement('span');
      args.className = 'cb-op-args';
      try { args.textContent = JSON.stringify(o.args); } catch { args.textContent = ''; }
      row.append(badge, code, args);
      opsHost.appendChild(row);
    }
    if (unsupported.length) {
      if (errEl) {
        errEl.textContent = t('chain.preview.unsupported', { ops: unsupported.join(', ') });
        errEl.classList.remove('hidden');
      }
    }
    for (const w of (Array.isArray(res.warnings) ? res.warnings : [])) {
      if (warnHost) cbWarnLine(warnHost, t('batch.warnline', { w: String(w) })); // the S55-B warnline precedent
    }
  }
  cbUpdateApplyState();
}

function cbUpdateApplyState() {
  const apply = $('cb-apply');
  const save = $('cb-save');
  if (apply) {
    const patch = cbLastPatch && cbLastPatch.ok ? cbLastPatch.patch : null;
    apply.disabled = cbApplying || !patch || chainUnsupportedOps(patch).length > 0;
  }
  if (save) save.disabled = cbApplying || !cbCanBuild;
}

function openChainBuilder(chainDoc) {
  if (!state.project) return;
  // A library load maps the engine's canonical steps back onto the editor
  // state (params ride as text rows / preset fields).
  if (chainDoc && Array.isArray(chainDoc.steps) && chainDoc.steps.length) {
    cbSteps = chainDoc.steps.map(s => {
      const base = { rows: [], pw: '', ph: '', pf: '' };
      if (s && s.recipeId !== undefined) {
        base.kind = 'recipe';
        base.id = s.recipeId;
        const params = s.params && typeof s.params === 'object' ? s.params : {};
        for (const [op, overrides] of Object.entries(params)) {
          if (!overrides || typeof overrides !== 'object') continue;
          for (const [key, value] of Object.entries(overrides)) {
            base.rows.push({ op, key, value });
          }
        }
      } else {
        base.kind = 'preset';
        base.id = (s && s.presetId !== undefined) ? s.presetId : PRESET_IDS[0];
        const params = s && s.params && typeof s.params === 'object' ? s.params : {};
        if (params.width !== undefined) base.pw = String(params.width);
        if (params.height !== undefined) base.ph = String(params.height);
        if (params.fps !== undefined) base.pf = String(params.fps);
      }
      return base;
    });
  } else {
    cbSteps = [{ kind: 'recipe', id: Object.keys(BUILTIN_RECIPES)[0] || '', rows: [], pw: '', ph: '', pf: '' }];
  }
  const nameEl = $('cb-name');
  const descEl = $('cb-desc');
  if (nameEl) nameEl.value = chainDoc && typeof chainDoc.name === 'string' ? chainDoc.name : '';
  if (descEl) descEl.value = chainDoc && typeof chainDoc.description === 'string' ? chainDoc.description : '';
  renderChainSteps();
  cbRecompute();
  $('chain-modal').classList.remove('hidden');
}

function closeChainBuilder() {
  const m = $('chain-modal');
  if (m) m.classList.add('hidden');
}

// 💾 Save to library: the builder state -> a named chain entry. Same name =
// overwrite (the cover-plans precedent: saving over an existing name replaces
// it); a NEW name respects the CHAINS_MAX cap.
async function saveChainToLibrary() {
  const nameEl = $('cb-name');
  const name = nameEl ? String(nameEl.value || '').trim() : '';
  if (!name) { toast(t('chain.name.empty'), 'warn'); return; } // keep the dialog open
  let chain;
  try {
    chain = cbBuildChain(); // STRICT: junk refuses with the engine's message
  } catch (e) {
    toast(t('chain.build.fail', { message: (e && e.message) || String(e) }), 'bad', 6000);
    return;
  }
  const lib = chainLibrary && typeof chainLibrary === 'object' ? chainLibrary : (chainLibrary = {});
  const keys = Object.keys(lib);
  if (!Object.hasOwn(lib, name) && keys.length >= CHAINS_MAX) {
    toast(t('chain.library.full', { max: CHAINS_MAX }), 'warn', 5200);
    return;
  }
  lib[name] = chain;
  const ok = await persistChainLibrary();
  if (!ok) {
    // the write failed: the entry stays out (honest in-memory state)
    if (keys.indexOf(name) < 0) delete lib[name];
    return;
  }
  renderChainList();
  toast(t('chain.saved', { name }), 'good', 5200);
  setStatus(t('chain.saved.status', { name }));
}

// ---------- the live applier (chainRunOp - HISTORY-FREE by contract) ----------
// Every op applies to state.project without pushing history: the ONE
// pushHistory() in applyChain is the whole run's undo scope (documented at
// the section header). Each branch mirrors the CLI's runRecipeStep contract
// (cli.mjs) onto the live store; a refusal THROWS (executeRecipe captures it
// as the failed step - the rollback path restores exactly).

// Track resolution like the CLI: id -> name -> kind words; 'first' resolves
// by the caller's kind preference (cmdAdd/pickTrack precedent).
function chainResolveTrack(ref) {
  const tracks = Array.isArray(state.project.tracks) ? state.project.tracks : [];
  if (ref === undefined || ref === null || String(ref) === '') {
    return { track: null, first: true };
  }
  const s = String(ref);
  const track = getTrack(s)
    || tracks.find(t => t && t.name === s)
    || ((s === 'video' || s === 'audio') ? tracks.find(t => t && t.kind === s) : null);
  return { track: track || null, first: false };
}

function chainResolveMedia(ref) {
  const s = String(ref);
  const media = Array.isArray(state.project.media) ? state.project.media : [];
  return media.find(m => m && m.name === s) || getMedia(s) || null;
}

// Mirror of store.js rescaleProjectElements (PRIVATE to the store): the chain
// applier applies the preset op history-free inside ONE undo scope, so the
// frame-change rescale (titles/captions/watermark margins) rides here. If the
// store's contract changes, both must change together (documented coupling).
function chainRescaleFrame(oldW, oldH, newW, newH) {
  const ow = Number(oldW), oh = Number(oldH), nw = Number(newW), nh = Number(newH);
  if (!(ow > 0 && oh > 0 && nw > 0 && nh > 0)) return;
  const sx = nw / ow, sy = nh / oh, s = Math.min(sx, sy);
  if (Math.abs(sx - 1) < 1e-6 && Math.abs(sy - 1) < 1e-6) return;
  for (const track of state.project.tracks || []) {
    for (const clip of track.clips || []) {
      const title = clip.title;
      if (title && title.on) {
        title.x = Math.round((Number(title.x) || 0) * sx);
        title.y = Math.round((Number(title.y) || 0) * sy);
        title.size = Math.max(8, Math.round((Number(title.size) || 64) * s));
      }
      if (clip.transform && (clip.transform.x || clip.transform.y)) {
        clip.transform.x = Math.round((Number(clip.transform.x) || 0) * sx);
        clip.transform.y = Math.round((Number(clip.transform.y) || 0) * sy);
      }
    }
  }
  const st = state.project.subtitleStyle;
  if (st) {
    st.size = Math.max(8, Math.round((Number(st.size) || 48) * s));
    st.bottom = Math.max(0, Math.round((Number(st.bottom) || 0) * sy));
  }
  const br = state.project.brand;
  if (br) br.margin = Math.max(0, Math.round((Number(br.margin) || 0) * s));
}

// Detached-copy mirrors of the store's private chromaCopy/colorCopy (the
// split-fragment contract: the nested bg/lut objects must never be shared).
function chainChromaCopy(chroma) {
  return chroma && typeof chroma === 'object'
    ? { ...chroma, bg: { ...(chroma.bg || {}) } }
    : null;
}
function chainColorCopy(color) {
  if (!color || typeof color !== 'object' || Array.isArray(color)) return null;
  const out = { ...color };
  if (out.lut && typeof out.lut === 'object' && !Array.isArray(out.lut)) out.lut = { ...out.lut };
  return out;
}

// The props field map (the CLI buildPropsPatch mirror - the S55-B
// batchPropsFanout precedent): recipe kebab-case patch keys -> the [field,
// value] pairs the appliers write. Returns { patch, bgMediaRef, fit, warnings }.
function chainPropsPatch(args) {
  const warnings = [];
  const patch = [];
  const num = (v) => Number(v);
  if (args.speed !== undefined) { const v = num(args.speed); if (Number.isFinite(v) && v > 0) patch.push(['speed', v]); }
  if (args.volume !== undefined) patch.push(['volume', num(args.volume)]);
  if (args.opacity !== undefined) patch.push(['opacity', num(args.opacity)]);
  if (args['fade-in'] !== undefined) patch.push(['fadeIn', num(args['fade-in'])]);
  if (args['fade-out'] !== undefined) patch.push(['fadeOut', num(args['fade-out'])]);
  if (args.scale !== undefined) patch.push(['transform.scale', num(args.scale)]);
  if (args.rotation !== undefined) patch.push(['transform.rotation', num(args.rotation)]);
  if (args.x !== undefined) patch.push(['transform.x', num(args.x)]);
  if (args.y !== undefined) patch.push(['transform.y', num(args.y)]);
  if (args.muted !== undefined) patch.push(['muted', !!args.muted]);
  const titlePatch = {};
  if (args.title !== undefined) titlePatch.text = String(args.title);
  if (args['title-on'] !== undefined) titlePatch.on = !!args['title-on'];
  if (args['title-size'] !== undefined) titlePatch.size = num(args['title-size']);
  if (Object.keys(titlePatch).length) patch.push(['title', titlePatch]);
  const chromaPatch = {};
  if (args['chroma-on'] !== undefined) chromaPatch.on = !!args['chroma-on'];
  if (args['chroma-color'] !== undefined) chromaPatch.color = String(args['chroma-color']);
  if (args['chroma-similarity'] !== undefined) chromaPatch.similarity = num(args['chroma-similarity']);
  if (args['chroma-blend'] !== undefined) chromaPatch.blend = num(args['chroma-blend']);
  const bgPatch = {};
  let bgMediaRef = null;
  if (args['chroma-bg-media'] !== undefined) {
    bgMediaRef = String(args['chroma-bg-media']);
    if (bgMediaRef === 'none' || bgMediaRef === '') { bgPatch.type = 'none'; bgPatch.mediaId = null; }
  }
  if (args['chroma-bg-color'] !== undefined) { bgPatch.type = 'color'; bgPatch.color = String(args['chroma-bg-color']); }
  if (bgMediaRef !== null && bgMediaRef !== 'none' && bgMediaRef !== '') {
    const media = chainResolveMedia(bgMediaRef); // id or name (the engine pre-pass already resolved it)
    if (media) { bgPatch.type = 'image'; bgPatch.mediaId = media.id; }
    else { warnings.push(t('batch.props.bgmedia.missing', { ref: bgMediaRef })); bgPatch.type = 'none'; bgPatch.mediaId = null; }
  }
  if (Object.keys(bgPatch).length) chromaPatch.bg = bgPatch;
  if (Object.keys(chromaPatch).length) patch.push(['chroma', chromaPatch]);
  const fit = args.fit !== undefined ? String(args.fit) : null;
  return { patch, bgMediaRef, fit, warnings };
}

// Write the props patch pairs onto ONE live clip (the batchPropsFanout field
// writer, live-project edition).
function chainPropsApplyToClip(clip, built) {
  if (built.fit && FIT_IDS.includes(built.fit)) clip.fit = built.fit;
  for (const [field, value] of built.patch) {
    if (field.startsWith('transform.')) {
      if (!clip.transform || typeof clip.transform !== 'object') clip.transform = { x: 0, y: 0, scale: 1, rotation: 0 };
      clip.transform[field.slice(10)] = value;
    } else if (field === 'title') {
      if (!clip.title || typeof clip.title !== 'object') clip.title = { on: false, text: '', x: 960, y: 540, size: 64, color: '#ffffff' };
      Object.assign(clip.title, value);
    } else if (field === 'chroma') {
      if (!clip.chroma || typeof clip.chroma !== 'object') {
        clip.chroma = { on: false, color: '#00ff00', similarity: 0.3, blend: 0.1, bg: { type: 'none', color: '#000000', mediaId: null } };
      }
      for (const [k, v] of Object.entries(value)) {
        if (k === 'bg' && v && typeof v === 'object') {
          if (!clip.chroma.bg || typeof clip.chroma.bg !== 'object') clip.chroma.bg = { type: 'none', color: '#000000', mediaId: null };
          Object.assign(clip.chroma.bg, v);
        } else {
          clip.chroma[k] = v;
        }
      }
    } else {
      clip[field] = value;
    }
  }
}

// ONE op of the composed patch against the LIVE project. Returns the step's
// data (executeRecipe merges data.warnings into the run warnings) or THROWS
// (the refusal the rollback path catches). HISTORY-FREE by contract.
async function chainRunOp(op, args) {
  const a = (args && typeof args === 'object') ? args : {};
  switch (op) {
    case 'preset': {
      // name -> the preset's frame; explicit width/height/fps win (the recipe
      // 'preset' op contract). The store's setProjectPreset/setProjectFormat
      // each push their own history entry - the chain mirrors them
      // history-free instead (the rescale mirror keeps the store contract).
      let w = null, h = null, fps = null;
      if (a.name !== undefined) {
        const p = getPreset(String(a.name)); // the engine pre-pass guaranteed the id
        if (!p) throw new Error(`preset "${a.name}" not found`);
        w = p.width; h = p.height;
        if (p.fps > 0) fps = p.fps;
      }
      if (a.width !== undefined) w = a.width;
      if (a.height !== undefined) h = a.height;
      if (a.fps !== undefined) fps = a.fps;
      if (w === null || h === null) throw new Error('preset: needs a preset name or width+height');
      chainRescaleFrame(state.project.width, state.project.height, w, h);
      state.project.width = Math.round(clamp(Number(w), 2, 16384));
      state.project.height = Math.round(clamp(Number(h), 2, 16384));
      if (Number.isFinite(Number(fps)) && Number(fps) > 0) state.project.fps = clamp(Number(fps), 1, 240);
      state.project.preset = presetIdFor(state.project.width, state.project.height);
      emit('change'); emit('preset');
      return { width: state.project.width, height: state.project.height, fps: state.project.fps };
    }
    case 'import': {
      // The CLI's comma-joined contract arrives as files[]; each file rides
      // the importMedia probe path (addMediaInfo is history-free).
      const files = Array.isArray(a.files) ? a.files : [];
      const added = [];
      const warnings = [];
      const normPath = (p) => String(p || '').replace(/[\\/]+/g, '/').toLowerCase();
      for (const p of files) {
        if (state.project.media.some(m => normPath(m.path) === normPath(p))) {
          warnings.push(t('chain.import.dup', { path: String(p) }));
          continue;
        }
        try {
          const info = await window.api.probe(p);
          const m = addMediaInfo(info);
          added.push(m);
          void generateThumb(m); // thumbnails are optional (the importMedia precedent)
        } catch (e) {
          warnings.push(t('chain.import.fail', { path: String(p), message: (e && e.message) || String(e) }));
        }
      }
      if (added.length) {
        emit('media');
        renderMediaBin();
        renderBrandPicker();
      }
      return { added: added.length, warnings };
    }
    case 'add': {
      const media = chainResolveMedia(a.media);
      if (!media) throw new Error(`media not found (by name or id): ${a.media}`);
      const resolved = chainResolveTrack(a.track);
      let track = resolved.track;
      if (!track) {
        // pickTrack 'first' fallback: the media's kind, else any track (the CLI contract)
        const tracks = Array.isArray(state.project.tracks) ? state.project.tracks : [];
        const kind = media.kind === 'audio' ? 'audio' : 'video';
        track = tracks.find(t => t && t.kind === kind) || tracks[0] || null;
      }
      if (!track) throw new Error(`no suitable track for --track ${a.track || 'first'}`);
      if (track.locked) throw new Error(`track "${track.name}" is locked`);
      if (!compatible(track, media)) {
        throw new Error(`media "${media.name}" (${media.kind}) is not compatible with track "${track.name}" (${track.kind})`);
      }
      const clip = makeClip(media, a.at); // makeClip is history-free (the store's own contract)
      track.clips.push(clip);
      reconcileTrack(track);
      selectClip(clip.id);
      emit('change');
      return { clipId: clip.id, start: clip.start, trackName: track.name };
    }
    case 'split': {
      // Mirror of store.splitClipAt WITHOUT its pushHistory (the fragment
      // contract verbatim: the halves detach chroma/color, the keyframes
      // remap at the boundary, the left keeps the original id).
      const clip = getClip(String(a.clip));
      if (!clip) throw new Error(`clip not found: ${a.clip}`);
      const t0 = Number(a.at);
      const media = getMedia(clip.mediaId);
      if (!media) throw new Error(`clip ${clip.id} has no media`);
      const local = (t0 - clip.start) * clip.speed;
      if (local <= 0.05 || local >= clip.duration * clip.speed - 0.05) {
        throw new Error(`split point ${t0}s is not strictly inside clip ${clip.id} (${clip.start}..${clipEnd(clip)})`);
      }
      const track = findClipTrack(clip.id);
      const left = { ...clip, transform: { ...clip.transform }, title: { ...clip.title } };
      const right = {
        ...clip, id: uid(),
        start: t0,
        inPoint: clip.inPoint + local,
        duration: clip.duration - (t0 - clip.start),
        transform: { ...clip.transform }, title: { ...clip.title },
        transition: null
      };
      const chromaL = chainChromaCopy(clip.chroma);
      const chromaR = chainChromaCopy(clip.chroma);
      if (chromaL) left.chroma = chromaL;
      if (chromaR) right.chroma = chromaR;
      const colorL = chainColorCopy(clip.color);
      const colorR = chainColorCopy(clip.color);
      if (colorL) left.color = colorL;
      if (colorR) right.color = colorR;
      if (Array.isArray(clip.keyframes)) {
        const splitLocal = t0 - clip.start;
        const keysLeft = [];
        const keysRight = [];
        for (const k of clip.keyframes) {
          const kt = Number(k && k.t);
          if (k && Number.isFinite(kt) && kt >= splitLocal) keysRight.push({ ...k, t: kt - splitLocal });
          else keysLeft.push({ ...k });
        }
        left.keyframes = keysLeft;
        right.keyframes = keysRight;
      }
      left.duration = t0 - clip.start;
      left.transition = null;
      const idx = track.clips.indexOf(clip);
      track.clips.splice(idx, 1, left, right);
      reconcileTrack(track);
      selectClip(right.id);
      emit('change');
      return { newClipId: right.id, clipIds: [left.id, right.id] };
    }
    case 'trim': {
      // Mirror of cmdTrim (moveClip + setClipDuration semantics, history-free)
      const clip = getClip(String(a.clip));
      if (!clip) throw new Error(`clip not found: ${a.clip}`);
      const track = findClipTrack(clip.id);
      if (!track || track.locked) throw new Error(`cannot trim a clip on a locked track`);
      const start = Number(a.start);
      const end = Number(a.end);
      const dur = end - start;
      if (!Number.isFinite(dur) || dur < 0.1) throw new Error(`trimmed duration would be ${dur}s (minimum 0.1s)`);
      const media = getMedia(clip.mediaId);
      clip.start = clamp(start, 0, media ? media.duration : Infinity); // moveClip's clamp
      const maxDur = media ? (media.duration - clip.inPoint) / clip.speed : Infinity;
      clip.duration = clamp(dur, Math.min(0.1, maxDur), maxDur); // setClipDuration's clamp
      reconcileTrack(track);
      emit('change');
      return { clipId: clip.id, start: clip.start, duration: clip.duration };
    }
    case 'move': {
      // Mirror of moveClip (history-free): clamp + optional track move + reconcile
      const clip = getClip(String(a.clip));
      if (!clip) throw new Error(`clip not found: ${a.clip}`);
      const fromTrack = findClipTrack(clip.id);
      if (!fromTrack) throw new Error(`clip ${clip.id} has no track`);
      let toTrack = fromTrack;
      if (a.track !== undefined && String(a.track) !== '') {
        const resolved = chainResolveTrack(a.track);
        const target = resolved.track;
        if (!target) throw new Error(`track not found: ${a.track}`);
        if (target.locked || fromTrack.locked) throw new Error(`track is locked`);
        const media = getMedia(clip.mediaId);
        if (!media || !compatible(target, media)) {
          throw new Error(`media of clip ${clip.id} is not compatible with track "${target.name}" (${target.kind})`);
        }
        toTrack = target;
      }
      const media = getMedia(clip.mediaId);
      clip.start = clamp(Number(a.to), 0, media ? media.duration : Infinity);
      if (toTrack !== fromTrack) {
        fromTrack.clips = fromTrack.clips.filter(c => c.id !== clip.id);
        toTrack.clips.push(clip);
        reconcileTrack(fromTrack);
        reconcileTrack(toTrack);
      } else {
        reconcileTrack(fromTrack);
      }
      emit('change');
      return { clipId: clip.id, start: clip.start, trackId: toTrack.id };
    }
    case 'props': {
      // The CLI recipePropsStep contract on the live store: an explicit clip
      // targets one clip; scope:"all" fans the patch over the target track's
      // unlocked clips (recipeScopeTracks mirror). Locked tracks are skipped
      // like every mutator (the batchPropsFanout precedent).
      const built = chainPropsPatch(a);
      const targets = [];
      if (a.scope === 'all') {
        const resolved = a.track !== undefined ? chainResolveTrack(a.track) : { track: null, first: true };
        const tracks = !resolved.first && resolved.track
          ? [resolved.track]
          : (Array.isArray(state.project.tracks) ? state.project.tracks : []);
        for (const tr of tracks) {
          if (!tr) continue;
          if (tr.locked) {
            if (Array.isArray(tr.clips) && tr.clips.length) {
              built.warnings.push(t('batch.props.lockedtrack', { name: tr.name || '' }));
            }
            continue;
          }
          for (const c of (Array.isArray(tr.clips) ? tr.clips : [])) targets.push(c);
        }
      } else {
        const clip = getClip(String(a.clip));
        if (!clip) throw new Error(`clip not found: ${a.clip}`);
        const tr = findClipTrack(clip.id);
        if (tr && tr.locked) built.warnings.push(t('batch.props.lockedtrack', { name: tr.name || '' }));
        else targets.push(clip);
      }
      for (const clip of targets) chainPropsApplyToClip(clip, built);
      emit('change');
      return { applied: targets.length, warnings: built.warnings };
    }
    case 'transition': {
      // Mirror of store.setTransition (history-free): the outgoing transition
      // lives on the earlier clip; the following clip re-spaces.
      const clip = getClip(String(a.clip));
      if (!clip) throw new Error(`clip not found: ${a.clip}`);
      const track = findClipTrack(clip.id);
      if (!track) throw new Error(`clip ${clip.id} has no track`);
      const clips = clipsSorted(track);
      const idx = clips.findIndex(c => c.id === clip.id);
      const next = idx >= 0 ? clips[idx + 1] : null;
      const warnings = [];
      if (!next) {
        // last clip on the track: an outgoing transition is meaningless (the
        // store's no-op policy - clear an existing one, never push history)
        if (clip.transition) {
          clip.transition = null;
          reconcileTrack(track);
          emit('change');
        }
        warnings.push(t('chain.transition.nonext', { clip: clip.id }));
        return { applied: false, warnings };
      }
      const type = String(a.type);
      if (!TRANSITION_LIST.includes(type)) throw new Error(`unknown transition type "${type}"`);
      let requested = a.duration !== undefined ? Number(a.duration)
        : (clip.transition && Number(clip.transition.duration)) || MIN_TRANSITION;
      if (!Number.isFinite(requested) || requested <= 0) requested = MIN_TRANSITION;
      if (track.locked) throw new Error(`track "${track.name}" is locked`);
      if (a.duration !== undefined) {
        next.start = Math.max(0, Math.max(clip.start, clipEnd(clip) - requested));
      }
      const overlap = clipEnd(clip) - next.start;
      const maxDur = Math.min(overlap, clip.duration, next.duration);
      if (!(maxDur > 0)) {
        clip.transition = null;
        reconcileTrack(track);
        emit('change');
        return { applied: false, warnings };
      }
      clip.transition = { type, duration: Math.min(requested, maxDur) };
      reconcileTrack(track);
      emit('change');
      return { applied: !!clip.transition, warnings };
    }
    case 'delete': {
      const clip = getClip(String(a.clip));
      if (!clip) throw new Error(`clip not found: ${a.clip}`);
      const track = findClipTrack(clip.id);
      if (!track) throw new Error(`clip ${clip.id} has no track`);
      if (track.locked) throw new Error(`track "${track.name}" is locked`);
      track.clips = track.clips.filter(c => c.id !== clip.id);
      if (state.selection.has(clip.id)) state.selection.delete(clip.id);
      if (state.selectedTransition === clip.id) state.selectedTransition = null;
      reconcileTrack(track);
      emit('change'); emit('selection');
      return { deleted: clip.id };
    }
    case 'subtitle-add': {
      // Mirror of store.addSubtitleCue (history-free)
      const start = Number(a.start) || 0;
      state.project.subtitles.push({
        id: uid(),
        start,
        end: Number(a.end) || (start + 3),
        text: String(a.text || '')
      });
      emit('change');
      return { added: 1 };
    }
    case 'subtitle-import': {
      // The file rides the house text-read IPC; parseSubtitles owns the shapes.
      const file = String(a.file || '');
      if (!file) throw new Error('subtitle-import: needs a file');
      let text = '';
      try {
        text = await window.api.readProject(file);
      } catch (e) {
        throw new Error(`could not read subtitle file "${file}"`);
      }
      const ext = /\.(srt|vtt|ass|ssa)$/i.exec(file);
      const cues = parseSubtitles(text, ext ? ext[1].toLowerCase() : 'srt');
      if (!Array.isArray(cues) || !cues.length) throw new Error(`no cues parsed from "${file}"`);
      for (const c of cues) {
        state.project.subtitles.push({ id: uid(), start: c.start, end: c.end, text: c.text });
      }
      state.project.subtitles.sort((x, y) => x.start - y.start);
      emit('change');
      return { imported: cues.length };
    }
    case 'subtitle-style': {
      // Mirror of recipeSubtitleStyleStep: a known style id applies that
      // style's patch fields (the GUI caption-style contract); explicit keys
      // win; the style id lands last (applyCaptionStyle's order).
      let patch = {};
      if (a.style !== undefined) {
        const st = CAPTION_STYLES.find(s => s && s.id === a.style);
        if (!st) throw new Error(`invalid subtitle style "${a.style}" (expected ${CAPTION_STYLES.map(s => s.id).join('|')})`);
        patch = { ...(st.patch || {}) };
      }
      const KEYS = [
        ['size', 'size'], ['color', 'color'], ['bottom', 'bottom'], ['outline', 'outline'],
        ['bg', 'bg'], ['bg-color', 'bgColor'], ['bg-opacity', 'bgOpacity'],
        ['animation', 'animation'], ['uppercase', 'uppercase']
      ];
      for (const [flag, field] of KEYS) {
        if (a[flag] !== undefined) patch[field] = a[flag];
      }
      Object.assign(state.project.subtitleStyle, patch);
      if (a.style !== undefined) state.project.subtitleStyle.style = String(a.style);
      emit('change');
      return { style: state.project.subtitleStyle.style };
    }
    case 'marker': {
      // Mirror of the marker store APIs (history-free), engine cross-rule:
      // exactly one of add/rename/remove/clear (validateRecipe already checked).
      const mk = Array.isArray(state.project.markers) ? state.project.markers : (state.project.markers = []);
      if (a.clear === true) {
        state.project.markers = [];
        emit('change');
        return { cleared: true };
      }
      if (a.add !== undefined) {
        const marker = {
          id: uid(),
          time: Math.round(Math.max(0, Number(a.add) || 0) * 1000) / 1000,
          label: String(a.label || '').slice(0, 120)
        };
        mk.push(marker);
        mk.sort((x, y) => x.time - y.time);
        emit('change');
        return { id: marker.id };
      }
      if (a.rename !== undefined) {
        const marker = mk.find(m => m.id === a.rename);
        if (!marker) throw new Error(`marker not found: ${a.rename}`);
        if (a.label !== undefined) marker.label = String(a.label).slice(0, 120);
        emit('change');
        return { id: marker.id };
      }
      if (a.remove !== undefined) {
        const before = mk.length;
        state.project.markers = mk.filter(m => m.id !== a.remove);
        if (state.project.markers.length === before) throw new Error(`marker not found: ${a.remove}`);
        emit('change');
        return { removed: a.remove };
      }
      throw new Error('marker: needs exactly one of add/rename/remove/clear');
    }
    case 'brand': {
      // kebab args -> the store's brand patch; 'none' is the documented
      // sentinel (the engine pre-pass resolves every other media reference).
      const patch = {};
      if (a.on !== undefined) patch.on = !!a.on;
      if (a.corner !== undefined) patch.corner = String(a.corner);
      if (a.scale !== undefined) patch.scale = Number(a.scale);
      if (a.opacity !== undefined) patch.opacity = Number(a.opacity);
      if (a.margin !== undefined) patch.margin = Number(a.margin);
      if (a.media !== undefined) {
        const ref = String(a.media);
        if (ref === 'none' || ref === '') {
          patch.mediaId = null;
        } else {
          const m = chainResolveMedia(ref);
          if (!m) throw new Error(`brand media not found (by name or id): ${ref}`);
          patch.mediaId = m.id;
        }
      }
      setBrand(patch, false); // commit=false: the chain's ONE history entry owns it
      emit('change');
      return { ok: true };
    }
    case 'mix': {
      // kebab args -> the store's mix patch (noise-remove/voice-preset map).
      const patch = {};
      if (a.ducking !== undefined) patch.ducking = !!a.ducking;
      if (a.loudnorm !== undefined) patch.loudnorm = !!a.loudnorm;
      if (a.music !== undefined) patch.music = Number(a.music);
      if (a.voice !== undefined) patch.voice = Number(a.voice);
      if (a['noise-remove'] !== undefined) patch.noiseRemove = !!a['noise-remove'];
      if (a['voice-preset'] !== undefined) {
        patch.voicePreset = a['voice-preset'] === 'none' ? null : String(a['voice-preset']);
      }
      setMix(patch, false); // commit=false: the chain's ONE history entry owns it
      emit('change');
      return { ok: true };
    }
    default:
      // executeRecipe only feeds validated ops; the unsupported set refuses
      // BEFORE the run, so this is the defensive net.
      throw new Error(`unknown op "${op}"`);
  }
}

// ---------- APPLY: the composed patch through THE recipe execution path,
// inside ONE undo scope (deliverable 1 + the ABORT-policy UX) ----------
async function applyChain() {
  if (cbApplying || !state.project) return;
  cbRecompute(); // the freshest verdict (the dialog state is live)
  const res = cbLastPatch;
  if (!res || !res.ok || !res.patch) {
    // ABORT policy surfaced: the engine refused the whole chain - toast the
    // verdict (errors already ride the banner; the toast names the refusal).
    toast(t('chain.apply.refused', { errors: (res && res.errors ? res.errors.join(' · ') : '') }), 'bad', 9000);
    return;
  }
  const patch = res.patch;
  const unsupported = chainUnsupportedOps(patch);
  if (unsupported.length) {
    // The documented applier boundary refuses the WHOLE chain BEFORE the
    // first mutation - abort-consistent (nothing has been applied).
    toast(t('chain.apply.unsupported', { ops: unsupported.join(', ') }), 'bad', 9000);
    return;
  }
  cbApplying = true;
  cbUpdateApplyState();
  const before = JSON.stringify(state.project); // the rollback snapshot (the macro.js contract)
  try {
    pushHistory(); // ONE undo step for the whole chain (the S22/S47 bulk pattern)
    // patch.ops ride THE recipe execution path: the composed ops wrapped in
    // the recipe envelope executeRecipe consumes (step -> op/args verbatim).
    const recipe = {
      format: RECIPE_FORMAT,
      version: RECIPE_VERSION,
      name: patch.chainName || t('chain.unnamed'),
      steps: patch.ops.map(o => ({ op: o.op, args: o.args }))
    };
    const projectApi = { run: async (op, args) => chainRunOp(op, args) };
    const out = await executeRecipe(projectApi, recipe);
    if (out.failedStep !== null && out.failedStep !== undefined) {
      // ABORT: roll back EXACTLY - undo the ONE entry + restore the snapshot
      // (the macro.js rollback contract; the future-stack residue is harmless
      // and the next edit clears it). Nothing partial survives.
      undo();
      state.project = JSON.parse(before);
      state.selection = new Set();
      state.selectedTransition = null;
      emit('change'); emit('selection');
      const fail = Array.isArray(out.results) ? out.results[out.failedStep] : null;
      toast(t('chain.apply.fail', {
        step: out.failedStep + 1,
        op: (fail && fail.op) || '?',
        message: (fail && fail.error) || '?'
      }), 'bad', 9000);
      setStatus(t('chain.apply.fail.status'));
      return;
    }
    emit('change');
    for (const w of (Array.isArray(out.warnings) ? out.warnings : [])) {
      toast(t('batch.warnline', { w: String(w) }), 'warn', 5200);
    }
    const name = patch.chainName || t('chain.unnamed');
    toast(t('chain.apply.done', { name, ops: patch.ops.length }), 'good', 6000);
    setStatus(t('chain.apply.done.status', { name, ops: patch.ops.length }));
  } catch (e) {
    // unexpected applier divergence: the same exact rollback (nothing
    // half-applies - the engine's abort contract ends at the GUI boundary).
    undo();
    state.project = JSON.parse(before);
    state.selection = new Set();
    state.selectedTransition = null;
    emit('change'); emit('selection');
    toast(t('chain.apply.fail', { step: '?', op: '?', message: (e && e.message) || String(e) }), 'bad', 9000);
    setStatus(t('chain.apply.fail.status'));
  } finally {
    cbApplying = false;
    cbUpdateApplyState();
  }
}

function wireChainLibrary() {
  const build = $('chain-build');
  if (build) build.addEventListener('click', () => openChainBuilder(null));
  const close = $('cb-close');
  if (close) close.addEventListener('click', closeChainBuilder);
  const cancel = $('cb-cancel');
  if (cancel) cancel.addEventListener('click', closeChainBuilder);
  const add = $('cb-add');
  if (add) add.addEventListener('click', cbAddStep);
  const apply = $('cb-apply');
  if (apply) apply.addEventListener('click', () => { void applyChain(); });
  const save = $('cb-save');
  if (save) save.addEventListener('click', () => { void saveChainToLibrary(); });
  const nameEl = $('cb-name');
  if (nameEl) nameEl.addEventListener('input', cbRecompute);
  const descEl = $('cb-desc');
  if (descEl) descEl.addEventListener('input', cbRecompute);
}

// ---------- boot ----------
async function boot() {
  newProject();
  // Sprint 19A: resolve the UI locale before any surface renders (persisted
  // ui-prefs choice wins, else navigator.language, else en).
  try { await initLocale(); } catch (e) { /* i18n must never block boot */ }
  await loadMediaToken(); // every /__media/ URL needs the per-launch token

  // OFL fonts are copied out of app.asar so ffmpeg can read them for drawtext
  try {
    if (window.api && typeof window.api.fontDir === 'function') {
      const dir = await window.api.fontDir();
      if (dir) setFontDir(dir);
    }
  } catch (e) { /* fall back to Arial */ }

  await preview.initPreview();
  initTimeline();
  initProps();
  wireToolbar();
  wireTransport();
  wireTimelineTools();
  wireSubsUI();
  wireStudio();
  wireExport();
  wireMontage();
  wireAutoCut();
  wireSceneCuts();
  wireMulticam();
  wireCovers();
  wireReview();
  wireMediaOrg();   // Sprint 18B: bulk bar + album bar wiring
  wireAlbums();     // Sprint 18B: smart albums
  wireDiskReport(); // Sprint 18B: 📦 disk report
  wireVersions();   // Sprint 18B: 🕘 project versions
  wireShorts();
  wirePublishPack(); // Sprint 31B (task-69): publish pack dialog
  wireFindMoment();  // Sprint 37B (task-76): find-moment dialog (spoken-word search)
  wireBatch();       // Sprint 55B (task-98): batch-from-data dialog (CSV -> variations -> queue)
  wireBatchRender(); // Sprint 57B (task-100): unattended batch render dialog (source -> plan -> run -> summary + resume)
  wireBeatSync();    // Sprint 38B (task-77): beat-grid lane scan + snap/montage dialogs
  wirePacing();      // Sprint 39B (task-78): pacing panel + overlay checkbox + marker click + popover
  wireAudioChainBuilder(); // Sprint 40B (task-79): Audio chain builder card (stage list + presets + bypass + preview + save/clear)
  wireDuckingEditor();   // Sprint 62B (task-110): Ducking editor card (threshold/ratio/attack/release + sidechain picker + live filter preview + apply/reset)
  wireAudioRepair();     // Sprint 63B (task-111): Audio repair card (four toggleable presets + schema param controls + live filter preview + apply/reset)
  wireMasteringChain();  // Sprint 64B (task-112): Mastering chain card (preset picker + S61 target compose + live filter preview + apply/clear)
  wireAudioMeter();      // Sprint 65B (task-113): Audio meter card (LUFS + peak bars + RMS readout over readMeter's contract + the meterArgs measure contract + the ingest seam)
  wireMacroRecorder();  // Sprint 54B (task-97): macro recorder card (record/stop/replay + library rows)
  wireTemplateLibrary(); // Sprint 56B (task-99): project template library card (gallery + save/new-from-template)
  wireChainLibrary();   // Sprint 58B (task-101): automation chains card + builder dialog (step list + patch preview + one-undo apply)
  wireCard();
  wireTemplates();
  wireSfx();
  wireTts();
  wireFormatModal();
  wireHelp();
  wireTranscript(); // Sprint 22: transcript editor (word chips, fillers)
  wireWelcome();
  wireCrashToggle(); // Sprint 20A: opt-in crash-report toggle + view affordance
  wireProxyPrefs();  // Sprint 35 (task-71 item 7): auto-proxy toggle (studio panel)
  wireTour();
  // S35 (task-71 item 3): load the persisted shortcut overrides from ui-prefs
  // BEFORE wireKeys builds the dispatch map (defaults win on junk values).
  await loadShortcutPrefs();
  wireKeys();
  wireShortcuts(); // S35: the shortcut editor modal (view + remap + reset)
  // task-45: built BEFORE wireModalFocus() so the S19-B MutationObserver sees
  // the runtime-created rename dialog root (focus-in / trap / restore for free).
  wireRenameDialog();
  // Sprint 47 (task-85): same adoption for the runtime-built destructive-
  // replace confirm dialog.
  wireOvdConfirm();
  // Sprint 48 (task-86): same adoption for the runtime-built sample-reload
  // confirm dialog.
  wireSampleConfirm();
  // Sprint 49 (task-87): same adoption for the runtime-built recent-switch
  // guard dialog, plus the toolbar recent-projects switcher wiring.
  wireRecentSwitchGuard();
  wireRecentSwitcher();
  // task-58: same adoption for the runtime-built batch relink dialog.
  wireRelinkBatch();
  // task-59: same adoption for the runtime-built project health dialog.
  wireProjectHealth();
  wireModalFocus(); // S19-B: dialog focus on open / trap / restore
  wireCtxMenu();    // S19-B: keyboard-operable context-menu items
  wireMenus();
  wireTime();
  wireLocale();   // Sprint 19A: EN/中文 switcher + data-i18n walker

  // Sprint 50 (task-88): restore the media-bin grouping preference (ui-prefs;
  // junk degrades to Off) BEFORE the first bin render, so the initial paint
  // already honours the saved mode + collapsed groups.
  try { await loadMediaGroupPrefs(); } catch (e) { /* defaults: Off */ }
  // Sprint 54B (task-97): restore the macro library from ui-prefs BEFORE the
  // first card render so the list paints loaded (junk degrades to dropped).
  try { await loadMacroLibrary(); } catch (e) { /* library restore must never block boot */ }
  // Sprint 56B (task-99): restore the template library from <userData>/templates.json
  // BEFORE the first card render so the list paints loaded (LENIENT read: a
  // corrupt entry is skipped; an unreadable/missing file degrades to empty).
  try { await loadTemplateLibrary(); } catch (e) { /* library restore must never block boot */ }
  // Sprint 58B (task-101): restore the chain library from <userData>/chains.json
  // BEFORE the first card render so the list paints loaded (the engine's
  // ALL-OR-NOTHING deserialize never half-loads; an unreadable/missing/corrupt
  // file degrades to empty - the templates.json precedent).
  try { await loadChainLibrary(); } catch (e) { /* library restore must never block boot */ }

  renderMediaBin();
  renderStudio();
  renderSubs();
  renderBrandPicker();
  refreshPreviewEmpty();
  updateTitle();
  renderMacroList(); // Sprint 54B: the macro card's list + idle state text
  renderTemplateList(); // Sprint 56B: the template card's list + library state text
  renderChainList(); // Sprint 58B: the chain card's list + library state text

  on('media', () => { renderMediaBin(); renderBrandPicker(); bsScheduleLaneScan(); }); // Sprint 38B: the beat lane scans lazily
  on('change', () => { updateTitle(); refreshPreviewEmpty(); if (subsTab === 'subs') renderSubs(); if (subsTab === 'project') renderStudio(); bsScheduleLaneScan(); pacingRescanPure(); }); // Sprint 38B: ... and re-scans after edits; Sprint 39B: the pure pacing re-analysis keeps shading/markers/panel in sync
  on('selection', () => refreshPreviewEmpty());
  on('preset', () => { updateFormatChip(); renderStudio(); });
  on('beats', () => { renderBeatsInfo(); renderStudio(); });
  on('playhead', updateActiveCueHighlight);

  try {
    const v = await window.api.version();
    $('status-version').textContent = `NovaCut Studio v${v}`;
  } catch (e) {}

  // S35 (task-71 item 4): restore pending export jobs persisted in ui-prefs
  // (listed as 'interrupted' in the dock, never auto-resumed) before the
  // welcome screen so the queue state is ready when it closes.
  try { await restoreQueueFromPrefs(); } catch (e) { /* queue restore must never block boot */ }
  // S35 (task-71 item 2): refresh the autosave indicator if a previous session
  // left state.lastAutosave unset (it is session-only, so this is a no-op).
  updateAutosaveIndicator();

  // autosave every 20s while there is unsaved work
  autosaveTimer = setInterval(autosaveTick, AUTOSAVE_MS);
  // S35 (task-71 item 4): best-effort queue persistence on unload too (the
  // debounced writer normally covers it; this catches a fast exit).
  window.addEventListener('beforeunload', () => { autosaveTick(); persistQueueSnapshot(); });

  await openWelcome();
  setStatus(t('status.ready.begin'));

  // debug/automation hooks: only when the page is opened with ?dev=1
  const devParam = new URLSearchParams(location.search).get('dev') === '1';
  if (devParam) window.__NC_DEV__ = true;
  if (window.__NC_DEV__ === true) {
    window.__novacut = {
      state,
      newProject, importMedia, addClipToTrack, addTrack, splitAtPlayhead,
      deleteSelection, setPlayhead, timelineDuration, serialize: serializeProject, deserialize,
      selectClip, clearSelection, getMedia, getTrack, findClipTrack, clipsSorted, getClip,
      setTransition, setClipProp, reconcileTrack, preview, runExport, isExporting,
      enqueueExports, getExportQueue, cancelExportJob, cancelAllExports, clearFinishedExports,
      renderMediaBin, renderStudio, renderSubs, switchTab,
      addSubtitleCue, importSubtitleCues, updateSubtitleCue, removeSubtitleCue, setSubtitleStyle,
      // Sprint 30B (task-66): subtitle profile picker + line-break preview
      setSubtitleProfile, renderSubtitleProfiles, renderSubProfilePreview,
      setProjectPreset, setProjectFormat, setBrand, setMix, setClipFit, setBeats, toggleBeatGrid,
      applyMontage, insertCard, openMontage, openCardModal, openExportModal, openWelcome,
      // S41 (task-80 item 1): the sample flow itself - the v2.2.0 gate's repro
      // path. Safe to double-call now: the in-flight guard coalesces re-entry.
      closeWelcome, loadSampleProject, saveFrame, analyseBeats, addMarkerAtPlayhead, drawCard, openAutoCut, openSceneCuts, openTemplates, openSfxModal, openShorts, openTtsModal, openMulticam, openCovers, openReview,
      // Sprint 29B (task-64): Auto Cut review flow - review state, applied
      // (accepted-silences) plan + the protect-this-pause action
      getAutoCutReview: () => acReview, getAutoCutAppliedPlan: () => acAppliedPlan,
      protectPauseAtPlayhead,
      // Sprint 22 (transcript editor): open/close + session inspection
      openTranscript, closeTranscript, getTranscriptSession: () => trSession,
      // Sprint 42 (task-81): transcript round 2 - the bulk estimation run,
      // the voice-replace action and the cue-scoped search for automation parity
      trEstimateAllTimings, trReplaceWithVoice, trRunSearch,
      // Sprint 47 (task-85): the destructive in-place replace - the entry
      // point + the confirm dialog's open/close for automation parity
      trReplaceDestructive, openOvdConfirm, closeOvdConfirm,
      // Sprint 48 (task-86): the sample-reload in-app decision (open/close for
      // automation parity) + the cover-plan cap verdict (pure helper)
      openSampleReloadConfirm, closeSampleConfirm, coverPlanSaveVerdict,
      // Sprint 49 (task-87): the recent-projects list (read + cap), the
      // quick-open entry point and the in-app switch guard (open/close for
      // automation parity)
      getRecentProjects: readRecentProjects, RECENT_PROJECTS_MAX,
      openRecentProject, openRecentSwitchGuard, closeRecentSwitchGuard,
      // Sprint 23B (context previews): read/set the selected mockup context
      getCvContext: () => cvContextId, setCvContext,
      // Sprint 24B (Repurposing GUI): plan + control inspection and the two
      // one-click actions (makeItAShort takes a short from getShortsPlan().shorts)
      getShortsPlan: () => shLastPlan,
      // Sprint 32B (task-68): the reframe bias rides the controls snapshot;
      // getShortsCoverTitle reads a short's live cover/title state
      getShortsControls: () => ({ fit: shFitMode, style: shCaptionStyle, bias: shReframeBias }),
      getShortsCoverTitle: (short) => (short && typeof short === 'object')
        ? { coverSource: short.coverSource, titleText: short.titleText } : null,
      makeItAShort, exportAllShorts,
      // Sprint 31B (task-69): publish pack - open/close/queue + session
      // inspection (last plan, persisted custom presets, current selection)
      openPublishPack, closePublishPack, queuePublishPack,
      getPublishPackPlan: () => ppLastPlan,
      getPublishPackPresets: () => ppPresets.slice(),
      getPublishPackSelection: () => (ppSelected ? ppSelectedTargets() : []),
      // Sprint 37B (task-76): find moment - open/close + session inspection
      // (last results, last index) for automation parity
      openFindMoment, closeFindMoment,
      getFindMomentResults: () => fmLastResults,
      getFindMomentIndex: () => fmLastIndex,
      // Sprint 55B (task-98): batch from data - open/close/queue + session
      // inspection (last spec, selected source, current mapping) for
      // automation parity
      openBatch, closeBatch, queueBatch,
      getBatchSpec: () => bsLastSpec,
      getBatchSource: () => bsSourceId,
      getBatchMapping: () => ({ ...bsMapping }),
      // Sprint 57B (task-100): unattended batch render - open/close + the run
      // controls + session inspection (source, selection, phase, last plan,
      // last results) for automation parity (the engine stays a pure import;
      // the GUI entry points ride here)
      openBatchRender, closeBatchRender, brStartClick, brStopClick, brResumeClick,
      getBatchRenderSession: () => ({
        source: brSourceId, selection: [...brSelection], phase: brPhase,
        running: brRunning, cancelRequested: brCancelRequested,
        plan: brLastPlan ? {
          ok: brLastPlan.ok, cycle: brLastPlan.cycle,
          warnings: brLastPlan.warnings.slice(), order: brLastPlan.plan.map(s => s.id)
        } : null,
        results: brResults ? brResults.map(r => ({ id: r.id, label: r.label, status: r.status, error: r.error })) : null
      }),
      getBatchRenderPlan: () => brLastPlan,
      getBatchRenderResults: () => (brResults ? brResults.slice() : null),
      // Sprint 38B (task-77): beat-sync GUI - open the two dialogs + session
      // inspection (beat-grid lane cache, last snap preview, last montage plan)
      openSnapPreview, openBeatMontage,
      getBeatGrids: () => state.beatGrids,
      getSnapPreview: () => bsSnapRows,
      getBeatMontagePlan: () => bsMontagePlan,
      // Sprint 39B (task-78): pacing GUI - the analysis run + session inspection
      // (the session cache, the suggestion apply entry point) for automation parity
      runPacingAnalysis,
      getPacingSession: () => state.pacing,
      pacingApplySuggestion,
      // Sprint 40B (task-79): audio chain builder - session inspection (the
      // editor track + stages) + the preset/save entry points for parity
      getAudioChainSession: () => ({ trackId: acbTrackId, stages: acbStages }),
      acbApplyPreset,
      acbSaveChain,
      // Sprint 41 (task-80): motion-aware reframe - the analysis run + the
      // last hint (Auto-chip state inspection) + the plan-cover registry read
      runMotionAnalysis,
      getShortsMotionHint: () => shMotionHint,
      listCoverPlans: () => listCoverPlanIds(),
      getCoverPlan: (id) => getCoverPlan(id),
      // Sprint 18B (Media & Project Management) hooks
      openAlbums, openDiskReport, openVersions, mediaSelection, setMediaTags, setMediaRating,
      addMediaKeyword, removeMediaKeyword, dropBrollAt,
      // Sprint 50 (task-88): media-bin grouping - mode setter + session
      // inspection (mode + collapsed keys) for automation parity
      setMediaGroupMode, getMediaGroupSession: () => ({ mode: mediaGroupMode, collapsed: [...mediaGroupCollapsed] }),
      // Sprint 26C (task-58): batch relink wizard
      openRelinkBatch, closeRelinkBatch, relinkMediaBatch,
      // Sprint 27 (task-59): project health report
      openProjectHealth, closeProjectHealth, getProjectHealthReport: () => healthLast,
      // Sprint 33B (task-67): podcast multicam auto-switch - the two card
      // actions + session inspection (last ⚡ plan snapshot, drift panel state)
      autoSwitchPlan, correctGroupDrift, applyDriftOffsets,
      getMcAutoPlan: () => mcLastAutoPlan, getMcDriftResults: () => mcDriftResults,
      // Sprint 34 (task-70): sponsor block + upload metadata + ASR helper -
      // the plan fragment, the two Captions-tab actions and the pure metadata
      // helpers (automation parity with the CLI `chapters` / `audio-for-asr`)
      buildSponsorBlock, insertSponsorBlock,
      prepareAsrAudio, exportChaptersDescription,
      chaptersFromProject, descriptionSkeleton,
      // Sprint 53B (task-96): Render Queue v2 - the scheduler funnel, the
      // pool/cycle session state, the resolver's execution verdict and the
      // meta-edit entry point (automation parity; the raw enqueueExports /
      // getExportQueue exports above stay as the pre-v2 escape hatch)
      enqueueQueueJobs, cancelHeldJob, editQueueJobMeta,
      getQueueSession: () => ({
        pending: schedPending.map(p => ({ ...p, dependsOn: p.dependsOn.slice() })),
        cycle: queueCycle ? { error: queueCycle.error, cycle: (queueCycle.cycle || []).slice() } : null
      }),
      getQueueOrder: () => schedResolve().order.map(j => j.id),
      // Sprint 54B (task-97): macro recorder GUI - the S54-A engine session +
      // the library surface for automation parity (the S54-A report's hook
      // list: isRecording/startRecording/stopRecording/resetRecording/
      // recordingOps/OP_NAMES/parseMacro/serializeMacro) + the GUI entry
      // points. resetRecording is the discard-mid-session hook (the GUI has
      // no discard button: the empty-capture guard makes an accidental
      // session harmless).
      isRecording: macro.isRecording, startRecording: macro.startRecording,
      stopRecording: macro.stopRecording, resetRecording: macro.resetRecording,
      recordingOps: macro.recordingOps, OP_NAMES: macro.OP_NAMES,
      parseMacro: macro.parseMacro, serializeMacro: macro.serializeMacro,
      openMacroNameDialog, beginMacroRecording, stopMacroRecording,
      replayMacroLiteral, replayMacroBatch, renameMacroEntry, deleteMacroEntry,
      getMacroLibrary: () => macroLibrary.map(e => ({ id: e.id, name: e.name, ops: e.macro.ops.length, anchored: !!e.macro.anchor })),
      getMacroRecordingAnchor: () => (macroRecordingAnchor ? { ...macroRecordingAnchor } : null),
      // Sprint 56B (task-99): project template library GUI - the save dialog +
      // the library actions + the library read for automation parity (the S56-A
      // engine stays a pure import; the GUI entry points ride here).
      openTemplateSaveDialog, closeTemplateSaveDialog, saveTemplateFromProject,
      newProjectFromTemplate, deleteTemplateEntry, TEMPLATES_MAX,
      getTemplateLibrary: () => templateListEntries().map(x => ({ id: x.id, name: x.name })),
      // Sprint 58B (task-101): automation chains GUI - the builder (open/close/
      // add/remove/move/apply/save) + the library actions + session inspection
      // for automation parity (the S58-A engine stays a pure import; the GUI
      // entry points ride here). getChainPatch exposes the last composition
      // verdict (ok/patch/errors/failedStep) like the plan-snapshot hooks.
      openChainBuilder, closeChainBuilder, cbAddStep, cbRemoveStep, cbMoveStep,
      applyChain, saveChainToLibrary, renameChainEntry, deleteChainEntry, CHAINS_MAX,
      getChainLibrary: () => chainListEntries().map(([name, c]) => ({ name, steps: (c && Array.isArray(c.steps)) ? c.steps.length : 0 })),
      getChainSession: () => ({
        steps: cbSteps.map(s => ({ kind: s.kind, id: s.id, rows: s.rows.map(r => ({ op: r.op, key: r.key, value: r.value })) })),
        name: $('cb-name') ? String($('cb-name').value || '') : '',
        description: $('cb-desc') ? String($('cb-desc').value || '') : '',
        patch: cbLastPatch ? {
          ok: cbLastPatch.ok,
          failedStep: cbLastPatch.failedStep,
          errors: cbLastPatch.errors.slice(),
          warnings: cbLastPatch.warnings.slice(),
          ops: cbLastPatch.patch ? cbLastPatch.patch.ops.map(o => ({ step: o.step, op: o.op, args: o.args })) : null,
          plan: cbLastPatch.patch ? cbLastPatch.patch.plan.map(p => ({ index: p.index, kind: p.kind, ref: p.ref, opNames: p.opNames.slice(), overrides: p.overrides })) : null
        } : null
      }),
      getChainPatch: () => cbLastPatch,
      // Sprint 61B (task-107): per-platform loudness GUI - session inspection
      // (platform + resolved target + measure text + last export source), the
      // platform setter and the two action entry points, plus the measure
      // ingest seam (the readout's feed until a dedicated loudness-measure IPC
      // lands - main.js/preload.js are out of this sprint's write scope).
      getLoudSession: () => ({
        platform: loudPlatformId,
        target: resolveLoudTarget(),
        measureText: loudMeasureText,
        lastExportPath: loudLastExportPath
      }),
      setLoudPlatform: (id) => {
        if (typeof id !== 'string' || !LOUDNESS_TARGET_IDS.includes(id)) return false;
        loudPlatformId = id;
        updateLoudTargetUI();
        return true;
      },
      masterToTargetClick: masterToTargetNow,
      measureLoudnessClick: measureLoudnessNow,
      // Sprint 62B (task-110): ducking editor GUI - session inspection (the
      // model + the resolved trigger + the composed filter), the param setter
      // (schema-validated) and the apply/reset entry points for automation
      // parity (the S62-A engine stays a pure import; ingestLoudnessMeasure
      // above stays the last key - its pin stands).
      getDuckingSession: () => ({
        state: { ...dkState },
        source: (() => { const s = dkResolvedSource(); return s ? s.id : null; })(),
        dirty: dkIsDirty(),
        filter: duckingFilterArgs(dkState)
      }),
      setDuckingParam: (key, value) => {
        if (typeof key !== 'string' || !Object.hasOwn(DUCKING_SCHEMA, key)) return false;
        const spec = DUCKING_SCHEMA[key];
        if (spec.type === 'boolean') dkState[key] = value === true;
        else if (spec.type === 'number') {
          const n = Number(value);
          if (!Number.isFinite(n)) return false;
          dkState[key] = clamp(n, spec.min, spec.max);
        } else {
          if (typeof value !== 'string') return false;
          dkState[key] = value;
        }
        updateDkUI();
        return true;
      },
      applyDuckingClick: dkApplyNow,
      resetDuckingClick: dkResetNow,
      // Sprint 63B (task-111): audio-repair presets GUI - session inspection
      // (track + canonical model + dirty + the composed repair / track-signal
      // filters), the preset toggle + schema-validated param setter and the
      // apply/reset entry points for automation parity (the S63-A engine
      // stays a pure import; ingestLoudnessMeasure above stays the last key
      // - its pin stands).
      getRepairSession: () => {
        const model = arpState ? arpModelFromState() : null;
        const { ids, opts } = model ? arpComposeInputs(model) : { ids: [], opts: {} };
        const chain = arpTrackId ? getTrackAudioChain(arpTrackId) : null;
        return {
          trackId: arpTrackId,
          model,
          dirty: arpIsDirty(),
          filter: composeRepairChains(ids, opts).filter,
          composed: chain ? composeWithAudioChain(chain, ids, opts).filter : null
        };
      },
      setRepairPreset: (id, on) => {
        if (typeof id !== 'string' || !Object.hasOwn(REPAIR_PRESETS, id) || !arpState[id]) return false;
        arpState[id].on = on === true;
        renderArpAll();
        return true;
      },
      setRepairParam: (id, key, value) => {
        if (typeof id !== 'string' || typeof key !== 'string') return false;
        if (!Object.hasOwn(REPAIR_PRESETS, id) || !arpState[id]) return false;
        const schema = REPAIR_PRESETS[id].params;
        if (!Object.hasOwn(schema, key)) return false;
        const spec = schema[key];
        if (spec.type === 'boolean') arpState[id][key] = value === true;
        else if (spec.type === 'number') {
          const n = Number(value);
          if (!Number.isFinite(n)) return false;
          arpState[id][key] = clamp(n, spec.min, spec.max);
        } else {
          // string enums match directly; numeric enums (deHum freq 50|60)
          // also accept their numeric strings (the house numeric-string
          // precedent - the engine canonicalizes both anyway).
          let v = value;
          if (!spec.enum.includes(v) && spec.enum.includes(Number(v))) v = Number(v);
          if (!spec.enum.includes(v)) return false;
          arpState[id][key] = v;
        }
        renderArpAll();
        return true;
      },
      applyRepairClick: arpApplyNow,
      resetRepairClick: arpResetNow,
      // Sprint 64B (task-112): mastering chain GUI - session inspection
      // (track + canonical model + dirty + the composed filter + the resolved
      // target), the registry-validated preset setter + the target-mode
      // setter and the apply/clear entry points for automation parity (the
      // S64-A engine stays a pure import; ingestLoudnessMeasure above stays
      // the last key - its pin stands).
      getMasteringSession: () => {
        const model = mstSessionModel();
        const targetInput = model.targetMode === 'export' ? model.target : undefined;
        const res = applyMasteringTarget(model.presetId, targetInput);
        return {
          trackId: mstTrackId,
          model,
          dirty: mstIsDirty(),
          filter: masteringChainToFilters(model.presetId, { target: targetInput }),
          target: res.target
        };
      },
      setMasteringPreset: (id) => {
        if (typeof id !== 'string' || !MASTERING_PRESET_IDS.includes(id.trim())) return false;
        mstPresetId = id.trim();
        renderMstAll();
        return true;
      },
      setMasteringTargetMode: (mode) => {
        if (mode !== 'preset' && mode !== 'export') return false;
        mstTargetMode = mode;
        renderMstAll();
        return true;
      },
      applyMasteringClick: mstApplyNow,
      clearMasteringClick: mstClearNow,
      // Sprint 65B (task-113): audio meter GUI - session inspection + the
      // registry-validated kind setter + the clear entry point + the meter
      // ingest seam (the meter's feed until a dedicated meter IPC lands -
      // main.js/preload.js are out of this sprint's write scope; the
      // contract key mirrors the card's contract line). ingestLoudnessMeasure
      // below stays the last key - its pin stands.
      getMeterSession: () => ({
        kind: metKind,
        source: metSource,
        hasText: metText !== null,
        reading: metText !== null ? readMeter(metKind, metText) : null,
        contract: meterArgs(metKind, metSource || '<source>')
      }),
      setMeterKind,
      clearMeterClick: metClearNow,
      ingestMeterReading,
      ingestLoudnessMeasure
    };
  }
}

boot();

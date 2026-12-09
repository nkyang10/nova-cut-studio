// i18n.js - Sprint 19A: minimal i18n infrastructure for the NovaCut Studio UI.
// Pure ESM: no DOM access at import time (the CLI and node --test import the
// renderer modules directly), and every navigator/console touch is guarded at
// call time so this module is safe in Node/test environments.
//
// Design notes (S19-A contract):
//   - catalogs: { en, 'zh-CN' } keyed by stable dot-namespaced string keys.
//     The en catalog mirrors the product's current literal strings exactly;
//     zh-CN is natural product Chinese written for zh-CN creators (e.g.
//     "Auto Cut" -> 自动剪辑, never a transliteration).
//   - t(key, params): {param} interpolation (single pass - a param value can
//     never introduce further placeholders; an unknown param leaves its
//     placeholder visible so gaps are debuggable). Fallback chain:
//     <active locale> -> en -> the key itself, plus a deduped console.warn on
//     the final fallback so a missing string is loud in dev but never crashes
//     a render.
//   - locale resolution: an explicit setLocale() call wins and is persisted
//     through the house ui-prefs pattern (app.js injects load/save via
//     setLocaleStore - the same readUiPrefs/writeUiPrefs file the S8 tour
//     flag lives in). Otherwise navigator.language starting with 'zh'
//     resolves to 'zh-CN', everything else to 'en'. navigator access is
//     guarded: Node 21+ exposes a global navigator WITHOUT .language, and
//     test stubs may hand over junk - both fall through to 'en'.
//   - onLocaleChange(fn) returns an unsubscribe; app.js re-renders its
//     extracted surfaces (data-i18n walker + t()-at-render sites) from there.
//   - coverageReport() powers the extraction audit: { total, translated, pct,
//     missing } - total counts en keys, translated counts en keys that also
//     carry a non-empty zh-CN value. Remaining untranslated keys are the
//     documented backlog, never silent gaps.

export const SUPPORTED_LOCALES = ['en', 'zh-CN'];
export const DEFAULT_LOCALE = 'en';
// What the locale switcher button shows for each locale (the OTHER one).
export const LOCALE_LABELS = { en: 'EN', 'zh-CN': '中文' };

// ---------- catalogs ----------
// Key conventions: <surface>.<name>[.<part>]; .title/.aria/.ph suffixes mark
// tooltip / accessible-name / placeholder variants of a visible label.
export const CATALOGS = {
  en: {
    // ----- app chrome -----
    'app.tagline': 'NovaCut Studio — cute edits, happy feeds',
    'app.name': 'NovaCut Studio',

    // ----- top toolbar -----
    'toolbar.logo.title': 'Open the start screen',
    'toolbar.project.name.aria': 'Project name',
    'toolbar.project.name.title': 'Click to rename this project',
    'toolbar.dirty.title': 'Unsaved changes',
    'toolbar.new': 'New',
    'toolbar.new.title': 'New project (Ctrl+N)',
    'toolbar.open': 'Open',
    'toolbar.open.title': 'Open project (Ctrl+O)',
    'toolbar.save': 'Save',
    'toolbar.save.title': 'Save project (Ctrl+S)',
    'toolbar.import': '＋ Media',
    'toolbar.import.title': 'Import media (Ctrl+I)',
    'toolbar.tool.select.title': 'Select / move (V)',
    'toolbar.tool.razor.title': 'Razor — split clips (R)',
    'toolbar.split': 'Split',
    'toolbar.split.title': 'Split at playhead (Ctrl+K)',
    'toolbar.delete': 'Delete',
    'toolbar.delete.title': 'Delete selection (Del)',
    'toolbar.undo.title': 'Undo (Ctrl+Z)',
    'toolbar.redo.title': 'Redo (Ctrl+Y)',
    'toolbar.snap': 'Snap',
    'toolbar.autocut': '✂ Auto Cut',
    'toolbar.autocut.title': 'Auto Cut — trim silences & dead air (Ctrl+Shift+X)',
    'toolbar.scenecuts': '🎞 Scene cuts',
    'toolbar.scenecuts.title': 'Scene cuts — shot-change markers, jump-cuts & B-roll suggestions (Ctrl+Shift+D)',
    'toolbar.shorts': '⚡ Shorts',
    'toolbar.shorts.title': '⚡ Shorts Factory — score your best moments into postable shorts (Ctrl+Shift+H)',
    'toolbar.montage': '🎬 Montage',
    'toolbar.montage.title': 'Build a beat-synced promo montage (Ctrl+M)',
    'toolbar.templates': '✨ Templates',
    'toolbar.templates.title': 'Templates — intro, outro, hook & lower-third cards in your brand palette (Ctrl+Shift+B)',
    'toolbar.multicam': '🎥 Multicam',
    'toolbar.multicam.title': 'Multicam — group camera angles, sync their audio & plan live-cut switches',
    'toolbar.covers': '🖼 Covers',
    'toolbar.covers.title': 'Cover Studio — platform-sized thumbnails, safe-zone guide & A/B test set',
    'toolbar.review': '💬 Review',
    'toolbar.review.title': 'Review & Feedback — time-stamped 💬 comments, annotated frame exports & contact sheets',
    'toolbar.titlecard': '✨ Title card',
    'toolbar.titlecard.title': 'Generate a title / end card (Ctrl+T)',
    'toolbar.safe.aria': 'Toggle platform safe-zone guides (Ctrl+Shift+G)',
    'toolbar.safe.title': 'Show platform safe-zone guides (Ctrl+Shift+G)',
    'toolbar.help.aria': 'Shortcuts and tips (F1)',
    'toolbar.help.title': 'Shortcuts & tips (F1)',
    'toolbar.format.title': 'Change the video format / aspect ratio',
    'toolbar.export': '⬆ Export',
    'toolbar.export.title': 'Export video (Ctrl+E)',
    'toolbar.locale.aria': 'Switch language',
    'toolbar.locale.title': 'Switch language / 切换语言',

    // ----- left panel tabs + media mini toolbar -----
    'tabs.media': 'Media',
    'tabs.captions': 'Captions',
    'tabs.studio': 'Studio',
    'media.add': '＋ Add',
    'media.add.title': 'Import media / subtitles',
    'media.card': '✨ Card',
    'media.card.title': 'Generate a title card',
    'media.montage': '🎬 Montage',
    'media.montage.title': 'Auto montage',
    'media.albums': '🗂 Albums',
    'media.albums.title': 'Smart albums — saved tag / rating / name filters over your library',
    'media.disk': '📦 Disk',
    'media.disk.title': 'Disk report — what your media costs, orphans & missing files',
    'media.versions': '🕘 Versions',
    'media.versions.title': 'Project versions — timestamped snapshots of the project file',
    // S19-B (a11y round 2): keyboard access for the media bin + rating stars
    'media.item.keys.aria': 'Enter adds it at the playhead · Space selects it',
    'media.star.aria': 'Rate {n} of 5 stars',
    'media.rating.aria': 'Media rating',
    'media.empty.title': 'Drop your clips here',
    'media.empty.sub': 'Videos, photos, music and subtitles<br>or press <b>Ctrl+I</b>',
    'bulk.aria': 'Bulk media actions',
    'bulk.count': '{n} selected',
    'bulk.tag': '🏷 Tag…',
    'bulk.tag.title': 'Add a tag to every selected media (case-insensitive)',
    'bulk.rate': '★ Rate…',
    'bulk.rate.title': 'Rate every selected media 0–5 stars (empty clears)',
    'bulk.keyword': '🔑 Keyword…',
    'bulk.keyword.title': 'Add a keyword token to every selected media',
    'bulk.all': 'All',
    'bulk.all.title': 'Select every media shown in the list',
    'bulk.clear': 'Clear',
    'bulk.clear.title': 'Clear the media selection',
    'album.bar.aria': 'Active smart album',
    'album.showall': '✕ Show all',
    'album.showall.title': 'Leave the album and show the whole library',

    // ----- captions panel -----
    'subs.add': '＋ Cue',
    'subs.add.title': 'Add a cue at the playhead',
    'subs.import': '⬆ Import',
    'subs.import.title': 'Import .srt / .vtt / .ass',
    'subs.split': '✂ Split',
    'subs.split.title': 'Split long cues into short ones',
    'subs.punchy': '✂ Punchy',
    'subs.punchy.title': 'Break cues into short punchy phrases (≤5 words)',
    'subs.autotime': '⏱ Time all cues',
    'subs.autotime.title': 'Estimate word timings from the audio under every cue (voiceover track first)',
    'subs.wordimport': '⬆ Word timings',
    'subs.wordimport.title': 'Import whisper-style word timings (.json) and align them onto the cues in order',
    'subs.export': '⬇ Export',
    'subs.export.title': 'Download all cues as .srt or .vtt',
    'subs.exportfmt.aria': 'Caption export format',
    'subs.exportfmt.title': 'Export format',
    'subs.burnin': 'Burn-in',
    'subs.sticker': 'Sticker',
    'subs.outline': 'Outline',
    'subs.caps': 'CAPS',
    'subs.size': 'Size',
    'subs.bottom': 'Bottom',
    'subs.text': 'Text',
    'subs.bgcolor': 'Sticker',
    'subs.anim': 'Anim',
    'subs.anim.fade': 'Fade',
    'subs.anim.pop': 'Pop',
    'subs.anim.slideup': 'Slide up',
    'subs.anim.none': 'None',
    'subs.hint': 'Import an .srt / .vtt / .ass file, or add cues at the playhead.',

    // ----- studio panel (heads + primary labels) -----
    'studio.format': '🎀 Format',
    'studio.brand': '💗 Brand watermark',
    'studio.sound': '🎚 Sound',
    'studio.beats': '🥁 Beat sync',
    'studio.promo': '✨ Promo helpers',
    'studio.brand.show': 'Show my logo',
    'studio.brand.logo': 'Logo',
    'studio.brand.logo.placeholder': '— choose an image from the media bin —',
    'studio.brand.corner': 'Corner',
    'studio.brand.size': 'Size',
    'studio.brand.margin': 'Margin',
    'studio.brand.opacity': 'Opacity',
    'studio.ducking': 'Auto-duck music under voice',
    'studio.loudnorm': 'Loudness normalise (−14 LUFS)',
    'studio.noise': 'Noise removal (hiss & hum)',
    'studio.music': 'Music',
    'studio.voice': 'Voice',
    'studio.voicepreset': 'Voice preset',
    'studio.voicepreset.none': 'None',
    'studio.voicepreset.podcast': 'Podcast',
    'studio.voicepreset.punchy': 'Punchy',
    'studio.voicepreset.asmr': 'ASMR',
    'studio.beats.info': 'Pick a music track, then analyse its tempo.',
    'studio.beats.analyse': 'Analyse beats',
    'studio.beats.grid': 'Beat grid',
    'studio.promo.montage': '🎬 Auto montage',
    'studio.promo.montage.sub': 'Cut selected clips to the beat',
    'studio.promo.card': '✨ Title card',
    'studio.promo.card.sub': 'Hook, end card or link-in-bio card',
    'studio.promo.frame': '🖼 Save thumbnail',
    'studio.promo.frame.sub': 'Export the current frame as PNG/JPG',
    'studio.promo.batch': '📦 Multi-size export',
    'studio.promo.batch.sub': 'YouTube + Shorts + Feed in one go',
    'studio.apply': 'Apply',

    // ----- preview + transport -----
    'preview.empty.title': 'Your stage is ready',
    'preview.empty.sub': 'Import a clip and drop it on the timeline',
    'transport.start.aria': 'Go to start (Home)',
    'transport.start.title': 'Go to start (Home)',
    'transport.back.aria': 'Step back one frame (Left arrow)',
    'transport.back.title': 'Step back one frame (←)',
    'transport.play.aria': 'Play or pause (Space)',
    'transport.play.title': 'Play / pause (Space)',
    'transport.fwd.aria': 'Step forward one frame (Right arrow)',
    'transport.fwd.title': 'Step forward one frame (→)',
    'transport.end.aria': 'Go to end (End)',
    'transport.end.title': 'Go to end (End)',
    'transport.loop.aria': 'Loop playback',
    'transport.loop.title': 'Loop playback',
    'transport.sfx.title': 'Browse the built-in sound-effect library',
    'transport.narrate.aria': 'Generate narration with text to speech',
    'transport.narrate.title': 'Generate narration from text (text-to-speech)',
    'transport.record.title': 'Record a voiceover',
    'transport.volume.aria': 'Master volume',
    'transport.volume.title': 'Master volume',
    'transport.zoom.aria': 'Timeline zoom',
    'transport.zoom.title': 'Timeline zoom',
    'transport.sfx': '🔊 SFX',
    'transport.narrate': '🗣 Narrate',
    'transport.record': '🎙 Voice',

    // ----- inspector -----
    'inspector.title': 'Inspector',
    'inspector.empty.title': 'Select a clip',
    'inspector.empty.sub': 'Pick a clip on the timeline to style it here.',

    // ----- timeline toolbar -----
    'timeline.label': 'Timeline',
    'timeline.marker': '📍 Marker',
    'timeline.marker.title': 'Add a marker at the playhead (Ctrl+Alt+M)',
    'timeline.closegap': '⇤ Close gap',
    'timeline.closegap.title': 'Close the nearest gap on this track',
    'timeline.beatgrid': 'Beat grid',
    'timeline.fit': 'Fit',
    'timeline.fit.title': 'Zoom to fit (Ctrl+0)',
    'timeline.zoomout.aria': 'Zoom timeline out',
    'timeline.zoomout.title': 'Zoom out',
    'timeline.zoom.aria': 'Timeline zoom level',
    'timeline.zoom.title': 'Zoom',
    'timeline.zoomin.aria': 'Zoom timeline in',
    'timeline.zoomin.title': 'Zoom in',
    'timeline.empty': 'Drag clips here from the Media panel<br><span>or press <b>Ctrl+M</b> for an instant montage</span>',

    // ----- status bar -----
    'status.ready': 'Ready ✨',
    'status.ready.begin': 'Ready — import media (Ctrl+I) to begin ✨',

    // ----- welcome / start screen -----
    'welcome.aria': 'NovaCut start screen',
    'welcome.close.aria': 'Close start screen (Esc)',
    'welcome.close.title': 'Close (Esc)',
    'welcome.eyebrow': '✨ NovaCut Studio',
    'welcome.title': 'Make something<br>worth sharing.',
    'welcome.sub': 'Vertical Shorts, YouTube videos and Instagram promos — cut, captioned and exported in minutes. Everything stays on your PC.',
    'welcome.start': 'Start creating',
    'welcome.open': 'Open a project',
    'welcome.hint': 'Pick a format on the right, or just start and change it later.',
    'welcome.what': '1 · What are you making?',
    'welcome.recent': '2 · Pick up where you left off',
    'welcome.recent.empty': 'No recent projects yet — your first edit will appear here.',
    'welcome.tip.label': 'Tip:',
    'welcome.tip': 'Press <b>Ctrl+I</b> to import clips, then drag them onto the timeline.',

    // ----- help modal -----
    'help.aria': 'Shortcuts and tips',
    'help.title': 'Shortcuts & tips',
    'help.close.aria': 'Close shortcuts and tips',
    'help.close.title': 'Close (Esc)',
    'help.group.playback': 'Playback',
    'help.group.editing': 'Editing',
    'help.group.creator': 'Creator tools',
    'help.group.media': 'Media organization',
    'help.group.projects': 'Projects',
    'help.tip': '<b>Creator tip:</b> keep captions inside the safe zone, set the format first (9:16 for Reels/Shorts), and use <b>Fit → Blur fill</b> when landscape clips meet a vertical frame.',
    'help.tour': '🌸 Restart the guided tour',
    'help.tour.aria': 'Restart the guided tour',

    // ----- export modal -----
    'export.aria': 'Export your video',
    'export.title': 'Export your video',
    'export.close.aria': 'Close export dialog',
    'export.close.title': 'Close (Esc)',
    'export.targets.head': 'Where is it going?',
    'export.batch': 'Also export the other checked sizes',
    'export.format': 'Format',
    'export.resolution': 'Resolution',
    'export.resolution.custom': 'Custom…',
    'export.custom.wh': 'W × H',
    'export.fps': 'Frame Rate',
    'export.fps.source': 'Match source',
    'export.quality': 'Quality',
    'export.encoder': 'Encoder',
    'export.encoder.auto': 'Auto (best available)',
    'export.encoder.x264': 'x264 (CPU) - maximum compatibility',
    'export.preset': 'Encoder preset',
    'export.finish.head': 'Finishing touches',
    'export.loudnorm': 'Loudness normalise (−14 LUFS)',
    'export.ducking': 'Auto-duck music under voice',
    'export.fit': 'When the frame differs',
    'export.fit.clip': "Use each clip's fit mode",
    'export.fit.blur': 'Blur fill (recommended)',
    'export.fit.cover': 'Fill and crop',
    'export.fit.contain': 'Fit with bars',
    'export.output': 'Output',
    'export.output.choose': 'choose…',
    'export.choose': 'Choose output file…',
    'export.hint': 'Tip: a thumbnail is just the current frame — use ✨ Save thumbnail in the Studio tab.',
    'export.cancel': 'Cancel',
    'export.start': 'Start export',

    // ----- export done modal -----
    'done.aria': 'Export complete',
    'done.title': 'Export complete 🎉',
    'done.text': 'Your video is ready!',
    'done.reveal': 'Show in folder',
    'done.close': 'Done',

    // ----- export queue dock -----
    'queue.aria': 'Export queue',
    'queue.title': '📦 Export queue',
    'queue.cancelall': 'Cancel all',
    'queue.cancelall.aria': 'Cancel all queued exports',
    'queue.cancelall.title': 'Cancel every queued export',
    'queue.close.aria': 'Close export queue panel',
    'queue.close.title': 'Clear finished jobs and close',

    // ----- montage modal -----
    'montage.aria': 'Auto montage',
    'montage.title': 'Auto montage 🎬',
    'montage.close.aria': 'Close auto montage dialog',
    'montage.close.title': 'Close (Esc)',
    'montage.clips': 'Clips to include',
    'montage.all': 'All',
    'montage.none': 'None',
    'montage.invert': 'Invert',
    'montage.how': 'How it should cut',
    'montage.shot': 'Shot length',
    'montage.transition': 'Transition',
    'montage.transdur': 'Transition length',
    'montage.beat': 'Snap cuts to the beat',
    'montage.music': 'Music',
    'montage.music.none': '— no music —',
    'montage.addmusic': 'Add music',
    'montage.cancel': 'Cancel',
    'montage.build': 'Build montage',

    // ----- auto cut modal -----
    'autocut.aria': 'Auto Cut',
    'autocut.title': 'Auto Cut ✂',
    'autocut.close.aria': 'Close Auto Cut dialog',
    'autocut.close.title': 'Close (Esc)',
    'autocut.hint': 'Detects silences and dead air in your video clips and trims them out with a ripple — the talking-head time-saver. Everything runs locally on your machine.',
    'autocut.threshold': ' Silence threshold',
    'autocut.minlen': ' Min silence length',
    'autocut.status': 'Analyzing media…',
    'autocut.cancel': 'Cancel',
    'autocut.apply': 'Apply cuts',

    // ----- scene cuts modal -----
    'scenecut.aria': 'Scene cuts',
    'scenecut.title': 'Scene cuts 🎬',
    'scenecut.close.aria': 'Close scene cuts dialog',
    'scenecut.close.title': 'Close (Esc)',
    'scenecut.detected': 'Detected scenes',
    'scenecut.threshold': ' Scene threshold',
    'scenecut.cutit': 'Cut it',
    'scenecut.markers': '📍 Add markers at scenes',
    'scenecut.jumpcut': '✂ Jump-cut at scene changes',
    'scenecut.broll': 'B-roll candidates',
    'scenecut.minshot': ' Min shot length',
    'scenecut.brollmedia': ' B-roll media',
    'scenecut.brollhint': 'Long shots (≥ min length) appear here — pick a video or photo above and drop it over the shot.',
    'scenecut.tagged': '💡 Tagged B-roll for short shots',
    'scenecut.maxshort': ' Max short shot',
    'scenecut.taggedhint': 'Every clip on the timeline is longer than the limit above — nothing needs covering right now.',
    'scenecut.done': 'Done',

    // ----- bulk organize modal -----
    // NOTE: the modal title + input placeholder are JS-owned (BULK_ORG_COPY
    // in app.js sets them per mode) - extracting those strings is backlog.
    'bulkmodal.aria': 'Bulk media action',
    'bulkmodal.close.aria': 'Close bulk action dialog',
    'bulkmodal.close.title': 'Close (Esc)',
    'bulkmodal.value': 'Value',
    'bulkmodal.rating': ' Rating',
    'bulkmodal.rating.clear': 'Clear rating',
    'bulkmodal.rating.aria': 'Rating to apply',
    'bulkmodal.rating.title': 'The rating applied to every selected media',
    'bulkmodal.cancel': 'Cancel',
    'bulkmodal.apply': 'Apply',

    // ----- smart albums modal -----
    'albums.aria': 'Smart albums',
    'albums.title': '🗂 Smart albums',
    'albums.close.aria': 'Close smart albums dialog',
    'albums.close.title': 'Close (Esc)',
    'albums.filters': 'Filters',
    'albums.filters.and': '(AND-composed)',
    'albums.kinds': ' Kinds',
    'albums.kind.video': 'Video',
    'albums.kind.image': 'Image',
    'albums.kind.audio': 'Audio',
    'albums.tags': 'Tags (any of, comma-separated)',
    'albums.tags.ph': 'beach, drone',
    'albums.rating': ' Rating',
    'albums.rating.any': 'any rating',
    'albums.rating.aria': 'Minimum rating',
    'albums.rating.title': 'Only media rated at least this many stars',
    'albums.keyword': 'Keyword (whole token)',
    'albums.keyword.ph': 'sunset',
    'albums.nameinc': 'Name contains',
    'albums.nameinc.ph': 'drone',
    'albums.savehead': 'Save the filter set',
    'albums.albumname': 'Album name',
    'albums.albumname.ph': 'Best beach B-roll',
    'albums.save': '💾 Save album',
    'albums.saved': 'Saved albums',
    'albums.persistnote': '<b>Where albums live:</b> saved albums are stored in your app data folder (the same <code>ui-prefs</code> file as the first-run tour flag) — <b>not</b> inside the <code>.ncproj</code>, so projects stay shareable. The album currently filtering the media panel is session-only.',
    'albums.done': 'Done',

    // ----- disk report modal -----
    'disk.aria': 'Disk report',
    'disk.title': '📦 Disk report',
    'disk.close.aria': 'Close disk report dialog',
    'disk.close.title': 'Close (Esc)',
    'disk.status': 'Scanning media files…',
    'disk.ondisk': 'On disk',
    'disk.orphaned': 'Orphaned',
    'disk.missing': 'Missing',
    'disk.show': ' Show',
    'disk.f.all': 'All',
    'disk.f.all.title': 'Show every media entry',
    'disk.f.used': 'Used',
    'disk.f.used.title': 'Only media referenced by at least one clip',
    'disk.f.orphan': 'Orphaned',
    'disk.f.orphan.title': 'Only media no clip references (safe to review for removal)',
    'disk.f.missing': 'Missing',
    'disk.f.missing.title': 'Only media whose file could not be found',
    'disk.sort': ' Sort',
    'disk.sort.aria': 'Sort the disk report',
    'disk.sort.title': 'Row order',
    'disk.sort.library': 'Library order',
    'disk.sort.size': 'Size (big first)',
    'disk.sort.name': 'Name (A→Z)',
    'disk.selectorphans': '🎯 Select orphaned media',
    'disk.selectorphans.title': 'Select every orphaned media in the media panel — bulk-tag, rate or remove them',
    'disk.rescan': '🔄 Re-scan',
    'disk.done': 'Done',

    // ----- project versions modal -----
    'versions.aria': 'Project versions',
    'versions.title': '🕘 Project versions',
    'versions.close.aria': 'Close project versions dialog',
    'versions.close.title': 'Close (Esc)',
    'versions.intro.1': 'Every snapshot is a plain sibling copy of your project file with the timestamp <b>embedded in its name</b> — no extra manifest files. The ',
    'versions.intro.2': ' are kept; older ones are deleted automatically after each snapshot or restore.',
    'versions.capnote': 'newest {n}',
    'versions.snapshot': '📸 Snapshot now',
    'versions.refresh': '🔄 Refresh',
    'versions.done': 'Done',

    // ----- shorts factory modal -----
    'shorts.aria': 'Shorts Factory',
    'shorts.title': '⚡ Shorts Factory',
    'shorts.close.aria': 'Close Shorts Factory dialog',
    'shorts.close.title': 'Close (Esc)',
    'shorts.proposed': 'Proposed shorts',
    'shorts.count': ' Number of shorts',
    'shorts.target': ' Target length',
    'shorts.status': 'Scoring your best moments…',
    'shorts.turn': 'Turn it into shorts',
    'shorts.hint': 'Each proposed short becomes its own video track with the highlight materialised as clips — speed, volume, fit and transform are carried over from your original edit so the short looks like your edit. Run <b>Scene cuts</b> and <b>Auto Cut</b> first for richer scoring (both optional).',
    'shorts.reanalyze': '🔍 Re-analyze',
    'shorts.create': '⚡ Create short track(s)',
    'shorts.cancel': 'Cancel',

    // ----- title card modal -----
    'card.aria': 'Title card generator',
    'card.title': 'Title card ✨',
    'card.close.aria': 'Close title card dialog',
    'card.close.title': 'Close (Esc)',
    'card.template': 'Template',
    'card.titlelabel': 'Title',
    'card.title.ph': 'wait for it…',
    'card.subtitle': 'Subtitle',
    'card.subtitle.ph': 'link in bio',
    'card.colour': 'Colour',
    'card.insert': 'Insert on the timeline at the playhead',
    'card.length': 'Length',
    'card.cancel': 'Cancel',
    'card.create': 'Create card',

    // ----- templates modal -----
    'templates.aria': 'Templates and brand kit',
    'templates.title': 'Templates ✨',
    'templates.close.aria': 'Close templates dialog',
    'templates.close.title': 'Close (Esc)',
    'templates.pick': 'Pick a template',
    'templates.mine': 'Make it yours',
    'templates.titlelabel': 'Title',
    'templates.title.ph': 'Welcome to my channel',
    'templates.subtitle': 'Subtitle',
    'templates.subtitle.ph': 'tips & tricks',
    'templates.handle': 'Your @handle',
    'templates.handle.ph': 'yourhandle',
    'templates.palette': 'Brand palette',
    'templates.duration': 'Duration',
    'templates.atend': 'Insert at the end of the timeline (great for outros)',
    'templates.cancel': 'Cancel',
    'templates.insert': 'Insert template',

    // ----- multicam modal -----
    'multicam.aria': 'Multicam groups',
    'multicam.title': '🎥 Multicam',
    'multicam.close.aria': 'Close multicam dialog',
    'multicam.close.title': 'Close (Esc)',
    'multicam.groups': 'Angle groups',
    'multicam.empty': 'No groups yet. <b>The workflow:</b> select 2+ video clips on the timeline (they become the camera angles of one take) → <b>Create group</b> → <b>Sync angles</b> aligns every camera to angle A by waveform → set a switch interval and <b>Apply cut plan</b> to turn the angles into a live-cut program. Everything runs locally.',
    'multicam.new': 'New group',
    'multicam.newhint': 'Select <b>2 or more video clips</b> on the timeline — marquee-drag or Ctrl+click. They become the group\'s camera angles in timeline order; each clip can belong to at most one group.',
    'multicam.groupname': 'Group name',
    'multicam.groupname.ph': 'Multicam 1',
    'multicam.create': '🎥 Create group from selection',
    'multicam.done': 'Done',

    // ----- covers modal -----
    'covers.aria': 'Cover studio',
    'covers.title': '🖼 Covers',
    'covers.close.aria': 'Close cover studio dialog',
    'covers.close.title': 'Close (Esc)',
    'covers.template': 'Template',
    'covers.platform': 'Platform size',
    'covers.palette': 'Brand palette',
    'covers.text': 'Text',
    'covers.headline': 'Headline',
    'covers.headline.ph': 'BOLD IDEA HERE',
    'covers.subtext': 'Subtext',
    'covers.subtext.ph': 'with details inside',
    'covers.number': 'Number',
    'covers.before': 'Before',
    'covers.before.ph': 'BEFORE',
    'covers.after': 'After',
    'covers.after.ph': 'AFTER',
    'covers.caption': 'Caption',
    'covers.caption.ph': 'reasons you need this',
    'covers.safezone': 'Safe-zone guide',
    'covers.useframe': '📸 Use current frame',
    'covers.abset': 'A/B set',
    'covers.abhint': 'Generate a deterministic <b>Cover A / B / C</b> set (rotating palettes, mirrored odd variants) — YouTube “Test & Compare” style — then export all three as full-size PNGs.',
    'covers.generate': '🧪 Generate A/B set',
    'covers.exportall': '⬇ Export all',
    'covers.done': 'Done',
    'covers.save': '💾 Save this cover',

    // ----- review modal -----
    'review.aria': 'Review and feedback',
    'review.title': '💬 Review',
    'review.close.aria': 'Close review dialog',
    'review.close.title': 'Close (Esc)',
    'review.newcomment': 'New comment at the playhead',
    'review.author': 'Author',
    'review.author.ph': 'Reviewer name',
    'review.label': 'Label',
    'review.label.ph': 'hook, intro, sound…',
    'review.comment': 'Comment',
    'review.comment.ph': 'What should change here? Full 500-character feedback — the project keeps every word (marker labels truncate).',
    'review.addpin': '💬 Add pin at playhead',
    'review.pinhint': 'Pins ride the timeline ruler as 💬 chips — click one to jump there. The CLI\'s <b>feedback-import</b> writes 💬 <b>markers</b> instead (120-char labels); this dialog is the full-text home, and <b>Import review JSON</b> dedupes re-imports.',
    'review.pins': 'Pins',
    'review.empty': 'No review comments yet. <b>The workflow:</b> play to a moment a reviewer flagged (or import their <b>novacut-review JSON</b>), type the feedback and <b>Add pin at playhead</b> — then <b>Export annotated frame</b> per pin or one <b>contact sheet</b> for the whole set. Everything stays local.',
    'review.import': '⬆ Import review JSON',
    'review.file.aria': 'NovaCut review JSON file',
    'review.export': '⬇ Export review JSON',
    'review.sheet': '🎞 Export contact sheet',
    'review.done': 'Done',

    // ----- SFX modal -----
    'sfx.aria': 'SFX library',
    'sfx.title': '🔊 SFX library',
    'sfx.close.aria': 'Close SFX library dialog',
    'sfx.close.title': 'Close (Esc)',
    'sfx.intro': 'Built-in effects synthesised locally by FFmpeg — nothing to download. <b>Generate</b> renders a wav and drops it on an SFX track at the playhead (the track is created on demand).',
    'sfx.done': 'Done',

    // ----- TTS / Narrate modal -----
    'tts.aria': 'Narration generator',
    'tts.title': '🗣 Narrate',
    'tts.close.aria': 'Close narration dialog',
    'tts.close.title': 'Close (Esc)',
    'tts.intro': 'Type or paste your script — Windows speaks it <b>offline</b> (System.Speech, nothing leaves your machine). The narration is saved to your app data folder and dropped on a <b>voice track at the playhead</b> (the track is created on demand). Prefer your own voice? Use 🎙 Voice to record the microphone instead.',
    'tts.script': 'Script',
    'tts.script.ph': 'Welcome to the channel…',
    'tts.voice': 'Voice',
    'tts.rate': 'Rate',
    'tts.pitch': 'Pitch',
    'tts.ratehint': 'Rate −10…10 changes speaking speed (0 = voice default). Pitch −10…10 shifts the voice up or down via a local FFmpeg pass (0 = unchanged).',
    'tts.cancel': 'Cancel',
    'tts.generate': 'Generate narration',

    // ----- format picker modal -----
    'format.aria': 'Video format',
    'format.title': 'Video format',
    'format.close.aria': 'Close video format dialog',
    'format.close.title': 'Close (Esc)',
    'format.hint': 'Changing the format re-frames the preview and export. Clips keep their positions; use each clip\'s <b>Fit</b> mode to choose how footage fills the new frame.',
    'format.close': 'Close',

    // ----- toasts + status bar (high-traffic subset; the rest is backlog) -----
    'toast.gap.closed': 'Gap closed',
    'toast.gap.nogap': 'No gap to close here',
    'toast.marker.added': 'Marker added',
    'status.marker': 'Marker at {tc}',
    'toast.keyframe.needclip': 'Select a clip first — keyframes animate one clip',
    'toast.keyframe.videoonly': 'Motion keyframes apply to video clips',
    'toast.keyframe.allkeyed': 'All four properties are already keyed at the playhead',
    'toast.keyframe.added.one': '◆ Keyframe at {tc} — 1 property keyed',
    'toast.keyframe.added.many': '◆ Keyframes at {tc} — {n} properties keyed',
    'status.keyframe': 'Keyframe added at {tc}',
    'status.split': 'Split at playhead',
    'status.split.none': 'Nothing to split at the playhead',
    'status.deleted': 'Deleted',
    'status.undo.none': 'Nothing to undo',
    'status.redo.none': 'Nothing to redo',
    'status.importing': 'Importing {n} file(s)…',
    'toast.imported': 'Imported {n} file(s)',
    'toast.safe.on': 'Safe-zone guides on',
    'toast.safe.off': 'Safe-zone guides off',

    // ----- help rows (label -> keys-column text; shortcut tokens stay as-is) -----
    'help.row.play': 'Play / pause',
    'help.row.rewind': 'Rewind 1s / pause / play',
    'help.row.frame': 'Step one frame',
    'help.row.frames10': 'Step 10 frames',
    'help.row.jump': 'Jump to start / end',
    'help.row.loop': 'Loop playback',
    'help.row.loop.keys': '🔁 in the transport bar',
    'help.row.import': 'Import media',
    'help.row.split': 'Split at playhead',
    'help.row.razor': 'Razor tool / select tool',
    'help.row.delete': 'Delete selection',
    'help.row.ripple': 'Ripple delete (close the hole)',
    'help.row.ripple.keys': 'Right-click a clip',
    'help.row.undoredo': 'Undo / redo',
    'help.row.marker': 'Add a marker',
    'help.row.marker.keys': 'M or 📍 Marker',
    'help.row.fit': 'Cycle clip fit mode',
    'help.row.selectall': 'Select all clips',
    'help.row.zoom': 'Zoom timeline',
    'help.row.zoomfit': 'Zoom to fit',
    'help.row.escdialog': 'Close any dialog or menu',
    'help.row.card': 'Title card generator',
    'help.row.templates': 'Templates — intro / outro / hook / lower third',
    'help.row.montage': 'Auto montage',
    'help.row.autocut': 'Auto Cut (remove silences)',
    'help.row.scenecuts': 'Scene cuts — markers, jump-cuts, B-roll',
    'help.row.multicam': '🎥 Multicam — angle groups, waveform sync, switch-plan live cuts',
    'help.row.multicam.keys': '🎥 Multicam toolbar button',
    'help.row.covers': '🖼 Covers — platform-sized thumbnails, safe-zone guide, A/B test set',
    'help.row.covers.keys': '🖼 Covers toolbar button',
    'help.row.review': '💬 Review — time-stamped comments, annotated frame exports & contact sheets',
    'help.row.review.keys': '💬 Review toolbar button',
    'help.row.albums': '🗂 Smart albums — saved tag / rating / name filters over the library',
    'help.row.albums.keys': 'Media panel → 🗂 Albums',
    'help.row.disk': '📦 Disk report — sizes, orphans & missing files',
    'help.row.disk.keys': 'Media panel → 📦 Disk',
    'help.row.versions': '🕘 Project versions — snapshots & restore (safety copy first)',
    'help.row.versions.keys': 'Media panel → 🕘 Versions',
    'help.row.keyframes': 'Keyframe at playhead — all four motion properties',
    'help.row.color': 'Color Studio — grade, LUT looks, ✨ auto color, before/after compare',
    'help.row.color.keys': 'Inspector → 🎨 Color',
    'help.row.shorts': '⚡ Shorts — score your best moments into postable shorts',
    'help.row.saveframe': 'Save frame / thumbnail',
    'help.row.safezone': 'Safe-zone guides',
    'help.row.punchy': 'Punchy caption split / .srt / .vtt export',
    'help.row.punchy.keys': 'Captions tab',
    'help.row.wordtiming': 'Word-level caption timing — ⏱ auto-time from local audio, ⬆ import whisper-style .json, karaoke highlight',
    'help.row.wordtiming.keys': 'Captions tab',
    'help.row.sfx': 'SFX library — whoosh, pop, ding & co.',
    'help.row.sfx.keys': '🔊 SFX in the transport bar',
    'help.row.noise': 'Noise removal + voice presets',
    'help.row.noise.keys': 'Studio tab → 🎚 Sound',
    'help.row.export': 'Export',
    'help.row.shortcuts': 'Shortcuts & tips',
    'help.row.tags': 'Tags, ★ ratings & keywords per media',
    'help.row.tags.keys': 'Media panel — hover a clip',
    'help.row.bulk': 'Bulk tag / rate / keyword ("tag 50 clips")',
    'help.row.bulk.keys': 'Click + Ctrl+click media → bulk bar',
    'help.row.mediakeys': 'Browse the media bin by keyboard',
    'help.row.mediakeys.keys': 'Tab · Enter · Space',
    'help.row.relink': '🔗 Relink a missing file',
    'help.row.relink.keys': '📦 Disk report → missing row',
    'help.row.broll': '💡 B-roll for short shots — one-click drops',
    'help.row.broll.keys': '🎞 Scene cuts → suggestions',
    'help.row.new': 'New project',
    'help.row.open': 'Open project',
    'help.row.save': 'Save / save as',
    'help.row.startscreen': 'Start screen',
    'help.row.startscreen.keys': 'Click the logo or Ctrl + Shift + W',
    'help.row.queue': 'Background export queue',
    'help.row.queue.keys': '📦 panel bottom-right while renders run',

    // ----- timeline rename dialog (task-45: the window.prompt() replacement) -----
    'rename.marker.title': 'Rename marker',
    'rename.marker.label': 'Marker label',
    'rename.track.title': 'Rename track',
    'rename.track.label': 'Track name',
    'rename.confirm': 'Rename',
    'rename.cancel': 'Cancel',
    'rename.close.aria': 'Close rename dialog',
    'rename.close.title': 'Close (Esc)',
    'rename.empty': 'Type a name first'
  },

  'zh-CN': {
    // ----- app chrome -----
    'app.tagline': 'NovaCut Studio — 可爱剪辑，快乐发布',
    'app.name': 'NovaCut Studio',

    // ----- top toolbar -----
    'toolbar.logo.title': '打开开始屏幕',
    'toolbar.project.name.aria': '项目名称',
    'toolbar.project.name.title': '点击重命名此项目',
    'toolbar.dirty.title': '有未保存的更改',
    'toolbar.new': '新建',
    'toolbar.new.title': '新建项目（Ctrl+N）',
    'toolbar.open': '打开',
    'toolbar.open.title': '打开项目（Ctrl+O）',
    'toolbar.save': '保存',
    'toolbar.save.title': '保存项目（Ctrl+S）',
    'toolbar.import': '＋ 素材',
    'toolbar.import.title': '导入素材（Ctrl+I）',
    'toolbar.tool.select.title': '选择 / 移动（V）',
    'toolbar.tool.razor.title': '剃刀 — 分割片段（R）',
    'toolbar.split': '分割',
    'toolbar.split.title': '在播放头处分割（Ctrl+K）',
    'toolbar.delete': '删除',
    'toolbar.delete.title': '删除所选（Del）',
    'toolbar.undo.title': '撤销（Ctrl+Z）',
    'toolbar.redo.title': '重做（Ctrl+Y）',
    'toolbar.snap': '磁吸',
    'toolbar.autocut': '✂ 自动剪辑',
    'toolbar.autocut.title': '自动剪辑 — 剪掉静音与冷场（Ctrl+Shift+X）',
    'toolbar.scenecuts': '🎞 场景剪辑',
    'toolbar.scenecuts.title': '场景剪辑 — 镜头切换标记、跳切与 B-roll 建议（Ctrl+Shift+D）',
    'toolbar.shorts': '⚡ 短视频',
    'toolbar.shorts.title': '⚡ 短视频工厂 — 把精彩瞬间评分成可直接发布的短视频（Ctrl+Shift+H）',
    'toolbar.montage': '🎬 卡点混剪',
    'toolbar.montage.title': '生成卡点混剪（Ctrl+M）',
    'toolbar.templates': '✨ 模板',
    'toolbar.templates.title': '模板 — 用你的品牌配色生成片头、片尾、钩子与字幕条卡片（Ctrl+Shift+B）',
    'toolbar.multicam': '🎥 多机位',
    'toolbar.multicam.title': '多机位 — 分组机位、对齐音频并规划切换点',
    'toolbar.covers': '🖼 封面',
    'toolbar.covers.title': '封面工作室 — 平台尺寸缩略图、安全区参考与 A/B 测试集',
    'toolbar.review': '💬 审阅',
    'toolbar.review.title': '审阅与反馈 — 带时间戳的 💬 评论、标注帧导出与联络表',
    'toolbar.titlecard': '✨ 标题卡',
    'toolbar.titlecard.title': '生成标题卡 / 片尾卡（Ctrl+T）',
    'toolbar.safe.aria': '显示或隐藏平台安全区参考（Ctrl+Shift+G）',
    'toolbar.safe.title': '显示平台安全区参考（Ctrl+Shift+G）',
    'toolbar.help.aria': '快捷键与技巧（F1）',
    'toolbar.help.title': '快捷键与技巧（F1）',
    'toolbar.format.title': '更改视频格式 / 画幅比例',
    'toolbar.export': '⬆ 导出',
    'toolbar.export.title': '导出视频（Ctrl+E）',
    'toolbar.locale.aria': '切换语言',
    'toolbar.locale.title': '切换语言 / Switch language',

    // ----- left panel tabs + media mini toolbar -----
    'tabs.media': '素材',
    'tabs.captions': '字幕',
    'tabs.studio': '工作室',
    'media.add': '＋ 添加',
    'media.add.title': '导入素材 / 字幕',
    'media.card': '✨ 卡片',
    'media.card.title': '生成标题卡',
    'media.montage': '🎬 混剪',
    'media.montage.title': '自动混剪',
    'media.albums': '🗂 相册',
    'media.albums.title': '智能相册 — 在素材库上保存标签 / 评分 / 名称筛选',
    'media.disk': '📦 磁盘',
    'media.disk.title': '磁盘报告 — 素材占用、孤儿文件与丢失文件',
    'media.versions': '🕘 版本',
    'media.versions.title': '项目版本 — 项目文件的时间戳快照',
    // S19-B (a11y round 2): media bin keyboard access + rating stars
    'media.item.keys.aria': 'Enter 在播放头处添加 · 空格 选中',
    'media.star.aria': '评分 {n}（共 5 星）',
    'media.rating.aria': '素材评分',
    'media.empty.title': '把片段拖到这里',
    'media.empty.sub': '视频、照片、音乐和字幕<br>或按 <b>Ctrl+I</b>',
    'bulk.aria': '批量素材操作',
    'bulk.count': '已选 {n} 项',
    'bulk.tag': '🏷 标签…',
    'bulk.tag.title': '给每个所选素材添加标签（不区分大小写）',
    'bulk.rate': '★ 评分…',
    'bulk.rate.title': '给每个所选素材打 0–5 星（留空清除）',
    'bulk.keyword': '🔑 关键词…',
    'bulk.keyword.title': '给每个所选素材添加关键词',
    'bulk.all': '全选',
    'bulk.all.title': '选中列表中显示的所有素材',
    'bulk.clear': '清除',
    'bulk.clear.title': '清除素材选择',
    'album.bar.aria': '当前智能相册',
    'album.showall': '✕ 显示全部',
    'album.showall.title': '退出相册并显示完整素材库',

    // ----- captions panel -----
    'subs.add': '＋ 字幕',
    'subs.add.title': '在播放头处添加字幕',
    'subs.import': '⬆ 导入',
    'subs.import.title': '导入 .srt / .vtt / .ass',
    'subs.split': '✂ 拆分',
    'subs.split.title': '把长字幕拆成短句',
    'subs.punchy': '✂ 短句化',
    'subs.punchy.title': '把字幕拆成短小有力的短语（≤5 词）',
    'subs.autotime': '⏱ 自动计时',
    'subs.autotime.title': '根据每条字幕下方的音频估算词级时间（优先人声轨）',
    'subs.wordimport': '⬆ 词级时间',
    'subs.wordimport.title': '导入 whisper 风格的词级时间（.json）并按顺序对齐到字幕',
    'subs.export': '⬇ 导出',
    'subs.export.title': '把所有字幕下载为 .srt 或 .vtt',
    'subs.exportfmt.aria': '字幕导出格式',
    'subs.exportfmt.title': '导出格式',
    'subs.burnin': '烧录',
    'subs.sticker': '贴纸',
    'subs.outline': '描边',
    'subs.caps': '全大写',
    'subs.size': '大小',
    'subs.bottom': '底部',
    'subs.text': '文字',
    'subs.bgcolor': '贴纸',
    'subs.anim': '动画',
    'subs.anim.fade': '淡入',
    'subs.anim.pop': '弹出',
    'subs.anim.slideup': '上滑',
    'subs.anim.none': '无',
    'subs.hint': '导入 .srt / .vtt / .ass 文件，或在播放头处添加字幕。',

    // ----- studio panel -----
    'studio.format': '🎀 格式',
    'studio.brand': '💗 品牌水印',
    'studio.sound': '🎚 声音',
    'studio.beats': '🥁 节拍同步',
    'studio.promo': '✨ 推广辅助',
    'studio.brand.show': '显示我的 Logo',
    'studio.brand.logo': 'Logo',
    'studio.brand.logo.placeholder': '— 从素材库选择一张图片 —',
    'studio.brand.corner': '位置',
    'studio.brand.size': '大小',
    'studio.brand.margin': '边距',
    'studio.brand.opacity': '不透明度',
    'studio.ducking': '人声时自动压低音乐',
    'studio.loudnorm': '响度标准化（−14 LUFS）',
    'studio.noise': '降噪（嘶声与嗡声）',
    'studio.music': '音乐',
    'studio.voice': '人声',
    'studio.voicepreset': '人声预设',
    'studio.voicepreset.none': '无',
    'studio.voicepreset.podcast': '播客',
    'studio.voicepreset.punchy': '有力',
    'studio.voicepreset.asmr': 'ASMR',
    'studio.beats.info': '先选择音乐轨道，然后分析它的节奏。',
    'studio.beats.analyse': '分析节拍',
    'studio.beats.grid': '节拍网格',
    'studio.promo.montage': '🎬 自动混剪',
    'studio.promo.montage.sub': '把所选片段剪到节拍上',
    'studio.promo.card': '✨ 标题卡',
    'studio.promo.card.sub': '钩子、片尾卡或主页链接卡',
    'studio.promo.frame': '🖼 保存缩略图',
    'studio.promo.frame.sub': '把当前帧导出为 PNG/JPG',
    'studio.promo.batch': '📦 多尺寸导出',
    'studio.promo.batch.sub': '一次导出 YouTube + 短视频 + 信息流',
    'studio.apply': '应用',

    // ----- preview + transport -----
    'preview.empty.title': '你的舞台已就绪',
    'preview.empty.sub': '导入片段并拖到时间线上',
    'transport.start.aria': '跳到开头（Home）',
    'transport.start.title': '跳到开头（Home）',
    'transport.back.aria': '后退一帧（左方向键）',
    'transport.back.title': '后退一帧（←）',
    'transport.play.aria': '播放或暂停（空格）',
    'transport.play.title': '播放 / 暂停（空格）',
    'transport.fwd.aria': '前进一帧（右方向键）',
    'transport.fwd.title': '前进一帧（→）',
    'transport.end.aria': '跳到结尾（End）',
    'transport.end.title': '跳到结尾（End）',
    'transport.loop.aria': '循环播放',
    'transport.loop.title': '循环播放',
    'transport.sfx.title': '浏览内置音效库',
    'transport.narrate.aria': '用文本转语音生成配音',
    'transport.narrate.title': '从文本生成配音（文本转语音）',
    'transport.record.title': '录制旁白',
    'transport.volume.aria': '主音量',
    'transport.volume.title': '主音量',
    'transport.zoom.aria': '时间线缩放',
    'transport.zoom.title': '时间线缩放',
    'transport.sfx': '🔊 音效',
    'transport.narrate': '🗣 配音',
    'transport.record': '🎙 录音',

    // ----- inspector -----
    'inspector.title': '检查器',
    'inspector.empty.title': '选择一个片段',
    'inspector.empty.sub': '在时间线上选择片段，在这里调整样式。',

    // ----- timeline toolbar -----
    'timeline.label': '时间线',
    'timeline.marker': '📍 标记',
    'timeline.marker.title': '在播放头处添加标记（Ctrl+Alt+M）',
    'timeline.closegap': '⇤ 闭合空隙',
    'timeline.closegap.title': '闭合此轨道上最近的空隙',
    'timeline.beatgrid': '节拍网格',
    'timeline.fit': '适配',
    'timeline.fit.title': '缩放适配（Ctrl+0）',
    'timeline.zoomout.aria': '缩小时间线',
    'timeline.zoomout.title': '缩小',
    'timeline.zoom.aria': '时间线缩放级别',
    'timeline.zoom.title': '缩放',
    'timeline.zoomin.aria': '放大时间线',
    'timeline.zoomin.title': '放大',
    'timeline.empty': '从素材面板把片段拖到这里<br><span>或按 <b>Ctrl+M</b> 立即生成混剪</span>',

    // ----- status bar -----
    'status.ready': '就绪 ✨',
    'status.ready.begin': '就绪 — 按 Ctrl+I 导入素材开始创作 ✨',

    // ----- welcome / start screen -----
    'welcome.aria': 'NovaCut 开始屏幕',
    'welcome.close.aria': '关闭开始屏幕（Esc）',
    'welcome.close.title': '关闭（Esc）',
    'welcome.eyebrow': '✨ NovaCut Studio',
    'welcome.title': '创作值得<br>分享的作品。',
    'welcome.sub': '竖屏短视频、YouTube 视频和 Instagram 推广 — 几分钟内完成剪辑、字幕和导出。一切都留在你的电脑上。',
    'welcome.start': '开始创作',
    'welcome.open': '打开项目',
    'welcome.hint': '在右边选一种格式，或者直接开始，之后随时可改。',
    'welcome.what': '1 · 你要做什么内容？',
    'welcome.recent': '2 · 继续上次的项目',
    'welcome.recent.empty': '还没有最近的项目 — 你的第一个剪辑会出现在这里。',
    'welcome.tip.label': '提示：',
    'welcome.tip': '按 <b>Ctrl+I</b> 导入片段，然后拖到时间线上。',

    // ----- help modal -----
    'help.aria': '快捷键与技巧',
    'help.title': '快捷键与技巧',
    'help.close.aria': '关闭快捷键与技巧',
    'help.close.title': '关闭（Esc）',
    'help.group.playback': '播放',
    'help.group.editing': '编辑',
    'help.group.creator': '创作工具',
    'help.group.media': '素材整理',
    'help.group.projects': '项目',
    'help.tip': '<b>创作提示：</b>把字幕放在安全区内，先设好格式（Reels/Shorts 用 9:16），横屏素材放进竖屏画面时用 <b>Fit → 模糊填充</b>。',
    'help.tour': '🌸 重看新手引导',
    'help.tour.aria': '重看新手引导',

    // ----- export modal -----
    'export.aria': '导出你的视频',
    'export.title': '导出你的视频',
    'export.close.aria': '关闭导出对话框',
    'export.close.title': '关闭（Esc）',
    'export.targets.head': '要发到哪里？',
    'export.batch': '同时导出其他勾选的尺寸',
    'export.format': '格式',
    'export.resolution': '分辨率',
    'export.resolution.custom': '自定义…',
    'export.custom.wh': '宽 × 高',
    'export.fps': '帧率',
    'export.fps.source': '跟随源视频',
    'export.quality': '画质',
    'export.encoder': '编码器',
    'export.encoder.auto': '自动（最佳可用）',
    'export.encoder.x264': 'x264（CPU）- 兼容性最好',
    'export.preset': '编码器预设',
    'export.finish.head': '收尾处理',
    'export.loudnorm': '响度标准化（−14 LUFS）',
    'export.ducking': '人声时自动压低音乐',
    'export.fit': '画面比例不同时',
    'export.fit.clip': "使用每个片段自己的适配模式",
    'export.fit.blur': '模糊填充（推荐）',
    'export.fit.cover': '填充并裁剪',
    'export.fit.contain': '留黑边适配',
    'export.output': '输出位置',
    'export.output.choose': '选择…',
    'export.choose': '选择输出文件…',
    'export.hint': '提示：缩略图就是当前帧 — 用工作室标签页的 ✨ 保存缩略图。',
    'export.cancel': '取消',
    'export.start': '开始导出',

    // ----- export done modal -----
    'done.aria': '导出完成',
    'done.title': '导出完成 🎉',
    'done.text': '你的视频准备好了！',
    'done.reveal': '在文件夹中显示',
    'done.close': '完成',

    // ----- export queue dock -----
    'queue.aria': '导出队列',
    'queue.title': '📦 导出队列',
    'queue.cancelall': '全部取消',
    'queue.cancelall.aria': '取消所有排队中的导出',
    'queue.cancelall.title': '取消每一个排队中的导出',
    'queue.close.aria': '关闭导出队列面板',
    'queue.close.title': '清除已完成任务并关闭',

    // ----- montage modal -----
    'montage.aria': '自动混剪',
    'montage.title': '自动混剪 🎬',
    'montage.close.aria': '关闭自动混剪对话框',
    'montage.close.title': '关闭（Esc）',
    'montage.clips': '要包含的片段',
    'montage.all': '全部',
    'montage.none': '无',
    'montage.invert': '反选',
    'montage.how': '剪辑方式',
    'montage.shot': '镜头长度',
    'montage.transition': '转场',
    'montage.transdur': '转场时长',
    'montage.beat': '剪辑点对齐节拍',
    'montage.music': '音乐',
    'montage.music.none': '— 无音乐 —',
    'montage.addmusic': '添加音乐',
    'montage.cancel': '取消',
    'montage.build': '生成混剪',

    // ----- auto cut modal -----
    'autocut.aria': '自动剪辑',
    'autocut.title': '自动剪辑 ✂',
    'autocut.close.aria': '关闭自动剪辑对话框',
    'autocut.close.title': '关闭（Esc）',
    'autocut.hint': '检测视频片段中的静音与冷场并用波纹删除剪掉 — 口播内容的省时利器。一切都在你的电脑上本地运行。',
    'autocut.threshold': ' 静音阈值',
    'autocut.minlen': ' 最短静音长度',
    'autocut.status': '正在分析素材…',
    'autocut.cancel': '取消',
    'autocut.apply': '应用剪辑',

    // ----- scene cuts modal -----
    'scenecut.aria': '场景剪辑',
    'scenecut.title': '场景剪辑 🎬',
    'scenecut.close.aria': '关闭场景剪辑对话框',
    'scenecut.close.title': '关闭（Esc）',
    'scenecut.detected': '检测到的场景',
    'scenecut.threshold': ' 场景阈值',
    'scenecut.cutit': '开始剪辑',
    'scenecut.markers': '📍 在场景处添加标记',
    'scenecut.jumpcut': '✂ 在镜头切换处跳切',
    'scenecut.broll': 'B-roll 候选',
    'scenecut.minshot': ' 最短镜头长度',
    'scenecut.brollmedia': ' B-roll 素材',
    'scenecut.brollhint': '长镜头（≥ 最短长度）会出现在这里 — 在上面选择视频或照片，盖到镜头上。',
    'scenecut.tagged': '💡 短镜头的标签 B-roll',
    'scenecut.maxshort': ' 最长短镜头',
    'scenecut.taggedhint': '时间线上的每个片段都比上面的限制更长 — 现在没有需要遮盖的地方。',
    'scenecut.done': '完成',

    // ----- bulk organize modal -----
    'bulkmodal.aria': '批量素材操作',
    'bulkmodal.close.aria': '关闭批量操作对话框',
    'bulkmodal.close.title': '关闭（Esc）',
    'bulkmodal.value': '值',
    'bulkmodal.rating': ' 评分',
    'bulkmodal.rating.clear': '清除评分',
    'bulkmodal.rating.aria': '要应用的评分',
    'bulkmodal.rating.title': '应用到每个所选素材的评分',
    'bulkmodal.cancel': '取消',
    'bulkmodal.apply': '应用',

    // ----- smart albums modal -----
    'albums.aria': '智能相册',
    'albums.title': '🗂 智能相册',
    'albums.close.aria': '关闭智能相册对话框',
    'albums.close.title': '关闭（Esc）',
    'albums.filters': '筛选条件',
    'albums.filters.and': '（AND 组合）',
    'albums.kinds': ' 类型',
    'albums.kind.video': '视频',
    'albums.kind.image': '图片',
    'albums.kind.audio': '音频',
    'albums.tags': '标签（任一，逗号分隔）',
    'albums.tags.ph': '海滩，无人机',
    'albums.rating': ' 评分',
    'albums.rating.any': '任意评分',
    'albums.rating.aria': '最低评分',
    'albums.rating.title': '只显示评分不低于此星数的素材',
    'albums.keyword': '关键词（完整词条）',
    'albums.keyword.ph': '日落',
    'albums.nameinc': '名称包含',
    'albums.nameinc.ph': '无人机',
    'albums.savehead': '保存筛选组合',
    'albums.albumname': '相册名称',
    'albums.albumname.ph': '最佳海滩 B-roll',
    'albums.save': '💾 保存相册',
    'albums.saved': '已保存的相册',
    'albums.persistnote': '<b>相册存放在哪：</b>已保存的相册存储在你的应用数据文件夹（与首次运行的引导标记同一个 <code>ui-prefs</code> 文件）— <b>不</b>在 <code>.ncproj</code> 内，所以项目保持可分享。当前筛选素材面板的相册仅本次会话有效。',
    'albums.done': '完成',

    // ----- disk report modal -----
    'disk.aria': '磁盘报告',
    'disk.title': '📦 磁盘报告',
    'disk.close.aria': '关闭磁盘报告对话框',
    'disk.close.title': '关闭（Esc）',
    'disk.status': '正在扫描素材文件…',
    'disk.ondisk': '占用磁盘',
    'disk.orphaned': '孤儿文件',
    'disk.missing': '丢失文件',
    'disk.show': ' 显示',
    'disk.f.all': '全部',
    'disk.f.all.title': '显示所有素材条目',
    'disk.f.used': '使用中',
    'disk.f.used.title': '只显示至少被一个片段引用的素材',
    'disk.f.orphan': '孤儿',
    'disk.f.orphan.title': '只显示没有任何片段引用的素材（可安全审查删除）',
    'disk.f.missing': '丢失',
    'disk.f.missing.title': '只显示找不到文件的素材',
    'disk.sort': ' 排序',
    'disk.sort.aria': '磁盘报告排序',
    'disk.sort.title': '行顺序',
    'disk.sort.library': '素材库顺序',
    'disk.sort.size': '大小（从大到小）',
    'disk.sort.name': '名称（A→Z）',
    'disk.selectorphans': '🎯 选中孤儿素材',
    'disk.selectorphans.title': '在素材面板选中所有孤儿素材 — 批量打标签、评分或删除',
    'disk.rescan': '🔄 重新扫描',
    'disk.done': '完成',

    // ----- project versions modal -----
    'versions.aria': '项目版本',
    'versions.title': '🕘 项目版本',
    'versions.close.aria': '关闭项目版本对话框',
    'versions.close.title': '关闭（Esc）',
    'versions.intro.1': '每个快照都是项目文件的一个普通副本，时间戳<b>嵌入在文件名中</b> — 无需额外的清单文件。系统会保留',
    'versions.intro.2': '；更早的快照会在每次快照或恢复后自动删除。',
    'versions.capnote': '最新的 {n} 个',
    'versions.snapshot': '📸 立即快照',
    'versions.refresh': '🔄 刷新',
    'versions.done': '完成',

    // ----- shorts factory modal -----
    'shorts.aria': '短视频工厂',
    'shorts.title': '⚡ 短视频工厂',
    'shorts.close.aria': '关闭短视频工厂对话框',
    'shorts.close.title': '关闭（Esc）',
    'shorts.proposed': '候选短视频',
    'shorts.count': ' 短视频数量',
    'shorts.target': ' 目标时长',
    'shorts.status': '正在为你的精彩瞬间评分…',
    'shorts.turn': '生成短视频',
    'shorts.hint': '每个候选短视频都会成为独立的视频轨道，精彩片段以素材形式落地 — 速度、音量、适配和变换都继承自你的原剪辑，所以短视频看起来就像你的剪辑。先运行<b>场景剪辑</b>和<b>自动剪辑</b>可以获得更丰富的评分（两者都可选）。',
    'shorts.reanalyze': '🔍 重新分析',
    'shorts.create': '⚡ 创建短视频轨道',
    'shorts.cancel': '取消',

    // ----- title card modal -----
    'card.aria': '标题卡生成器',
    'card.title': '标题卡 ✨',
    'card.close.aria': '关闭标题卡对话框',
    'card.close.title': '关闭（Esc）',
    'card.template': '模板',
    'card.titlelabel': '标题',
    'card.title.ph': '好戏在后头…',
    'card.subtitle': '副标题',
    'card.subtitle.ph': '链接在主页',
    'card.colour': '颜色',
    'card.insert': '在播放头处插入到时间线',
    'card.length': '时长',
    'card.cancel': '取消',
    'card.create': '创建卡片',

    // ----- templates modal -----
    'templates.aria': '模板与品牌套件',
    'templates.title': '模板 ✨',
    'templates.close.aria': '关闭模板对话框',
    'templates.close.title': '关闭（Esc）',
    'templates.pick': '选择模板',
    'templates.mine': '个性化设置',
    'templates.titlelabel': '标题',
    'templates.title.ph': '欢迎来到我的频道',
    'templates.subtitle': '副标题',
    'templates.subtitle.ph': '技巧与干货',
    'templates.handle': '你的 @账号',
    'templates.handle.ph': 'yourhandle',
    'templates.palette': '品牌配色',
    'templates.duration': '时长',
    'templates.atend': '插入到时间线末尾（很适合片尾）',
    'templates.cancel': '取消',
    'templates.insert': '插入模板',

    // ----- multicam modal -----
    'multicam.aria': '多机位分组',
    'multicam.title': '🎥 多机位',
    'multicam.close.aria': '关闭多机位对话框',
    'multicam.close.title': '关闭（Esc）',
    'multicam.groups': '机位分组',
    'multicam.empty': '还没有分组。<b>工作流：</b>在时间线上选择 2 个以上视频片段（它们成为同一条素材的机位角度）→ <b>创建分组</b> → <b>对齐机位</b>按波形把每台相机对齐到机位 A → 设置切换间隔并<b>应用剪辑计划</b>，把机位变成多机位切换节目。一切都在本地运行。',
    'multicam.new': '新建分组',
    'multicam.newhint': '在时间线上选择 <b>2 个或更多视频片段</b> — 框选或 Ctrl+点击。它们按时间线顺序成为分组的机位角度；每个片段最多属于一个分组。',
    'multicam.groupname': '分组名称',
    'multicam.groupname.ph': '多机位 1',
    'multicam.create': '🎥 从所选创建分组',
    'multicam.done': '完成',

    // ----- covers modal -----
    'covers.aria': '封面工作室',
    'covers.title': '🖼 封面',
    'covers.close.aria': '关闭封面工作室对话框',
    'covers.close.title': '关闭（Esc）',
    'covers.template': '模板',
    'covers.platform': '平台尺寸',
    'covers.palette': '品牌配色',
    'covers.text': '文字',
    'covers.headline': '主标题',
    'covers.headline.ph': '醒目标题写在这里',
    'covers.subtext': '副文字',
    'covers.subtext.ph': '细节在视频里',
    'covers.number': '数字',
    'covers.before': '使用前',
    'covers.before.ph': '使用前',
    'covers.after': '使用后',
    'covers.after.ph': '使用后',
    'covers.caption': '说明文字',
    'covers.caption.ph': '你为什么需要它',
    'covers.safezone': '安全区参考',
    'covers.useframe': '📸 使用当前帧',
    'covers.abset': 'A/B 测试集',
    'covers.abhint': '生成确定性的 <b>封面 A / B / C</b> 套件（轮换配色、奇数变体镜像）— YouTube“测试与比较”风格 — 然后把三张都导出为全尺寸 PNG。',
    'covers.generate': '🧪 生成 A/B 套件',
    'covers.exportall': '⬇ 全部导出',
    'covers.done': '完成',
    'covers.save': '💾 保存此封面',

    // ----- review modal -----
    'review.aria': '审阅与反馈',
    'review.title': '💬 审阅',
    'review.close.aria': '关闭审阅对话框',
    'review.close.title': '关闭（Esc）',
    'review.newcomment': '在播放头处新建评论',
    'review.author': '作者',
    'review.author.ph': '审阅者姓名',
    'review.label': '标签',
    'review.label.ph': '钩子、开场、声音…',
    'review.comment': '评论',
    'review.comment.ph': '这里应该改什么？完整的 500 字符反馈 — 项目会保留每一个字（标记标签会截断）。',
    'review.addpin': '💬 在播放头处添加图钉',
    'review.pinhint': '图钉以 💬 筹码的形式出现在时间线标尺上 — 点击即可跳转。CLI 的 <b>feedback-import</b> 写入的是 💬 <b>标记</b>（120 字符标签）；这个对话框保存全文，<b>导入审阅 JSON</b> 会对重复导入去重。',
    'review.pins': '图钉',
    'review.empty': '还没有审阅评论。<b>工作流：</b>播放到审阅者标记的时刻（或导入他们的 <b>novacut-review JSON</b>），输入反馈并<b>在播放头处添加图钉</b> — 然后每个图钉<b>导出标注帧</b>，或为整套导出一个<b>联络表</b>。一切都在本地。',
    'review.import': '⬆ 导入审阅 JSON',
    'review.file.aria': 'NovaCut 审阅 JSON 文件',
    'review.export': '⬇ 导出审阅 JSON',
    'review.sheet': '🎞 导出联络表',
    'review.done': '完成',

    // ----- SFX modal -----
    'sfx.aria': '音效库',
    'sfx.title': '🔊 音效库',
    'sfx.close.aria': '关闭音效库对话框',
    'sfx.close.title': '关闭（Esc）',
    'sfx.intro': '内置音效由 FFmpeg 在本地合成 — 无需下载。<b>生成</b>会渲染一个 wav 并放到播放头处的音效轨道（轨道按需创建）。',
    'sfx.done': '完成',

    // ----- TTS / Narrate modal -----
    'tts.aria': '配音生成器',
    'tts.title': '🗣 配音',
    'tts.close.aria': '关闭配音对话框',
    'tts.close.title': '关闭（Esc）',
    'tts.intro': '输入或粘贴你的脚本 — Windows <b>离线</b>朗读它（System.Speech，任何内容都不会离开你的电脑）。配音保存到应用数据文件夹并放到<b>播放头处的人声轨道</b>（轨道按需创建）。更喜欢自己的声音？用 🎙 录音 录制麦克风。',
    'tts.script': '脚本',
    'tts.script.ph': '欢迎来到我的频道…',
    'tts.voice': '语音',
    'tts.rate': '语速',
    'tts.pitch': '音调',
    'tts.ratehint': '语速 −10…10 改变朗读速度（0 = 语音默认）。音调 −10…10 通过本地 FFmpeg 处理升调或降调（0 = 不变）。',
    'tts.cancel': '取消',
    'tts.generate': '生成配音',

    // ----- format picker modal -----
    'format.aria': '视频格式',
    'format.title': '视频格式',
    'format.close.aria': '关闭视频格式对话框',
    'format.close.title': '关闭（Esc）',
    'format.hint': '更改格式会重新调整预览和导出。片段保持位置不变；用每个片段的<b>适配</b>模式选择画面如何填满新画框。',
    'format.close': '关闭',

    // ----- toasts + status bar -----
    'toast.gap.closed': '空隙已闭合',
    'toast.gap.nogap': '这里没有可闭合的空隙',
    'toast.marker.added': '标记已添加',
    'status.marker': '标记位于 {tc}',
    'toast.keyframe.needclip': '先选择一个片段 — 关键帧针对单个片段生效',
    'toast.keyframe.videoonly': '运动关键帧只适用于视频片段',
    'toast.keyframe.allkeyed': '四个属性在播放头处都已打关键帧',
    'toast.keyframe.added.one': '◆ 关键帧已添加到 {tc} — 1 个属性',
    'toast.keyframe.added.many': '◆ 关键帧已添加到 {tc} — {n} 个属性',
    'status.keyframe': '关键帧已添加到 {tc}',
    'status.split': '已在播放头处分割',
    'status.split.none': '播放头处没有可分割的内容',
    'status.deleted': '已删除',
    'status.undo.none': '没有可撤销的操作',
    'status.redo.none': '没有可重做的操作',
    'status.importing': '正在导入 {n} 个文件…',
    'toast.imported': '已导入 {n} 个文件',
    'toast.safe.on': '安全区参考已开启',
    'toast.safe.off': '安全区参考已关闭',

    // ----- help rows -----
    'help.row.play': '播放 / 暂停',
    'help.row.rewind': '快退 1 秒 / 暂停 / 播放',
    'help.row.frame': '单帧步进',
    'help.row.frames10': '步进 10 帧',
    'help.row.jump': '跳到开头 / 结尾',
    'help.row.loop': '循环播放',
    'help.row.loop.keys': '播放控制栏的 🔁',
    'help.row.import': '导入素材',
    'help.row.split': '在播放头处分割',
    'help.row.razor': '剃刀工具 / 选择工具',
    'help.row.delete': '删除所选',
    'help.row.ripple': '波纹删除（闭合空隙）',
    'help.row.ripple.keys': '右键点击片段',
    'help.row.undoredo': '撤销 / 重做',
    'help.row.marker': '添加标记',
    'help.row.marker.keys': 'M 或 📍 标记',
    'help.row.fit': '切换片段适配模式',
    'help.row.selectall': '全选片段',
    'help.row.zoom': '时间线缩放',
    'help.row.zoomfit': '缩放适配',
    'help.row.escdialog': '关闭任意对话框或菜单',
    'help.row.card': '标题卡生成器',
    'help.row.templates': '模板 — 片头 / 片尾 / 钩子 / 字幕条',
    'help.row.montage': '自动混剪',
    'help.row.autocut': '自动剪辑（去除静音）',
    'help.row.scenecuts': '场景剪辑 — 标记、跳切、B-roll',
    'help.row.multicam': '🎥 多机位 — 机位分组、波形对齐、切换计划',
    'help.row.multicam.keys': '🎥 多机位工具栏按钮',
    'help.row.covers': '🖼 封面 — 平台尺寸缩略图、安全区参考、A/B 测试集',
    'help.row.covers.keys': '🖼 封面工具栏按钮',
    'help.row.review': '💬 审阅 — 时间戳评论、标注帧导出与联络表',
    'help.row.review.keys': '💬 审阅工具栏按钮',
    'help.row.albums': '🗂 智能相册 — 在素材库上保存标签 / 评分 / 名称筛选',
    'help.row.albums.keys': '素材面板 → 🗂 相册',
    'help.row.disk': '📦 磁盘报告 — 占用、孤儿与丢失文件',
    'help.row.disk.keys': '素材面板 → 📦 磁盘',
    'help.row.versions': '🕘 项目版本 — 快照与恢复（先存安全副本）',
    'help.row.versions.keys': '素材面板 → 🕘 版本',
    'help.row.keyframes': '在播放头处打关键帧 — 四个运动属性',
    'help.row.color': '调色工作室 — 调色、LUT 风格、✨ 自动调色、前后对比',
    'help.row.color.keys': '检查器 → 🎨 调色',
    'help.row.shorts': '⚡ 短视频 — 把精彩瞬间变成可发布的短视频',
    'help.row.saveframe': '保存帧 / 缩略图',
    'help.row.safezone': '安全区参考',
    'help.row.punchy': '短句字幕拆分 / .srt / .vtt 导出',
    'help.row.punchy.keys': '字幕标签页',
    'help.row.wordtiming': '词级字幕时间 — ⏱ 本地音频自动计时、⬆ 导入 whisper 风格 .json、卡拉OK高亮',
    'help.row.wordtiming.keys': '字幕标签页',
    'help.row.sfx': '音效库 — whoosh、pop、ding 等',
    'help.row.sfx.keys': '播放控制栏的 🔊 音效',
    'help.row.noise': '降噪 + 人声预设',
    'help.row.noise.keys': '工作室标签页 → 🎚 声音',
    'help.row.export': '导出',
    'help.row.shortcuts': '快捷键与技巧',
    'help.row.tags': '每个素材的标签、★ 评分与关键词',
    'help.row.tags.keys': '素材面板 — 悬停片段',
    'help.row.bulk': '批量标签 / 评分 / 关键词（“给 50 个素材打标签”）',
    'help.row.bulk.keys': '点击 + Ctrl+点击素材 → 批量栏',
    'help.row.mediakeys': '用键盘浏览素材库',
    'help.row.mediakeys.keys': 'Tab · Enter · 空格',
    'help.row.relink': '🔗 重新链接丢失的文件',
    'help.row.relink.keys': '📦 磁盘报告 → 丢失行',
    'help.row.broll': '💡 短镜头 B-roll — 一键放置',
    'help.row.broll.keys': '🎞 场景剪辑 → 建议',
    'help.row.new': '新建项目',
    'help.row.open': '打开项目',
    'help.row.save': '保存 / 另存为',
    'help.row.startscreen': '开始屏幕',
    'help.row.startscreen.keys': '点击 Logo 或 Ctrl + Shift + W',
    'help.row.queue': '后台导出队列',
    'help.row.queue.keys': '渲染时右下角的 📦 面板',

    // ----- timeline rename dialog (task-45: 替代 window.prompt() 的重命名对话框) -----
    'rename.marker.title': '重命名标记',
    'rename.marker.label': '标记名称',
    'rename.track.title': '重命名轨道',
    'rename.track.label': '轨道名称',
    'rename.confirm': '重命名',
    'rename.cancel': '取消',
    'rename.close.aria': '关闭重命名对话框',
    'rename.close.title': '关闭（Esc）',
    'rename.empty': '先输入名称'
  }
};

// ---------- state ----------
let currentLocale = null;      // null = resolve from the environment each time
let localeStore = null;        // { load, save } injected by app.js (ui-prefs)
let localeListeners = [];
const warnedKeys = new Set();  // dedupe dev-console warns per key

// Environment locale: navigator.language 'zh*' -> 'zh-CN', else en. Guarded
// for Node: Node 21+ has a global navigator WITHOUT .language, test stubs may
// hand over junk (numbers, objects, throwing getters) - everything falls
// through to the default.
function envLocale() {
  try {
    if (typeof navigator !== 'undefined' && navigator &&
        typeof navigator.language === 'string' &&
        /^zh/i.test(navigator.language.trim())) {
      return 'zh-CN';
    }
  } catch (e) { /* no navigator / junk getter: default locale */ }
  return DEFAULT_LOCALE;
}

// The active locale: an explicit setLocale() (or a persisted value loaded by
// initLocale) wins; otherwise the environment decides.
export function getLocale() {
  return currentLocale || envLocale();
}

function isSupported(loc) {
  return SUPPORTED_LOCALES.includes(loc);
}

function notify(prev, next) {
  if (prev === next) return;
  for (const fn of localeListeners.slice()) {
    try { fn(next, prev); } catch (e) { /* a broken subscriber must not break the switch */ }
  }
}

// Explicit locale choice: wins over the environment, persists through the
// injected ui-prefs store, notifies subscribers. Invalid input is rejected
// (no state change, dev-console warn) - callers get the locale that stayed.
export function setLocale(loc) {
  if (!isSupported(loc)) {
    try { console.warn(`[i18n] setLocale: unsupported locale ${JSON.stringify(loc)} - keeping ${getLocale()}`); } catch (e) { /* no console */ }
    return getLocale();
  }
  const prev = getLocale();
  currentLocale = loc;
  if (localeStore && typeof localeStore.save === 'function') {
    try { localeStore.save(loc); } catch (e) { /* persistence must never break the switch */ }
  }
  notify(prev, loc);
  return loc;
}

// app.js injects the house ui-prefs persistence (readUiPrefs/writeUiPrefs -
// the same file the S8 tour flag lives in). load() returns the persisted
// locale string or null; save() persists the new choice.
export function setLocaleStore(store) {
  localeStore = store && typeof store === 'object' ? store : null;
}

// Boot-time resolution: a valid persisted locale wins; otherwise the
// environment (navigator) decides. Called once by app.js before the UI wires
// up; safe to call again (re-reads the store). Never throws.
export async function initLocale() {
  let persisted = null;
  if (localeStore && typeof localeStore.load === 'function') {
    try { persisted = await localeStore.load(); } catch (e) { persisted = null; }
  }
  const prev = currentLocale;
  currentLocale = isSupported(persisted) ? persisted : null;
  notify(prev, getLocale());
  return getLocale();
}

// Subscribe to locale changes; returns an unsubscribe function. Subscribers
// receive (next, prev). A throwing subscriber is skipped, never propagated.
export function onLocaleChange(fn) {
  if (typeof fn !== 'function') return () => {};
  localeListeners.push(fn);
  return () => {
    const i = localeListeners.indexOf(fn);
    if (i >= 0) localeListeners.splice(i, 1);
  };
}

// Translate. {param} interpolation is single-pass (param values can never
// introduce further placeholders); an unknown param leaves its placeholder
// visible so gaps are debuggable. Fallback chain: active locale -> en -> the
// key itself, with a deduped console.warn on the final fallback.
export function t(key, params) {
  const k = String(key == null ? '' : key);
  const loc = getLocale();
  let value = null;
  const cat = CATALOGS[loc];
  if (cat && typeof cat[k] === 'string' && cat[k] !== '') value = cat[k];
  if (value == null && loc !== DEFAULT_LOCALE) {
    const en = CATALOGS[DEFAULT_LOCALE];
    if (en && typeof en[k] === 'string' && en[k] !== '') value = en[k];
  }
  if (value == null) {
    if (!warnedKeys.has(k)) {
      warnedKeys.add(k);
      try { console.warn(`[i18n] missing key "${k}" (locale ${loc}) - falling back to the key itself`); } catch (e) { /* no console */ }
    }
    value = k;
  }
  if (params && typeof params === 'object') {
    // single pass: replace {name} only from params, never recursively
    value = value.replace(/\{(\w+)\}/g, (whole, name) => {
      const v = params[name];
      return v == null ? whole : String(v);
    });
  }
  return value;
}

// Extraction audit: total counts the en catalog (the source of truth for
// user-visible strings), translated counts en keys that also carry a
// non-empty zh-CN value. `missing` lists the untranslated keys - the
// documented backlog, never silent gaps.
export function coverageReport() {
  const en = CATALOGS[DEFAULT_LOCALE];
  const zh = CATALOGS['zh-CN'] || {};
  const keys = Object.keys(en);
  const missing = keys.filter(k => typeof zh[k] !== 'string' || zh[k] === '');
  const translated = keys.length - missing.length;
  const pct = keys.length ? Math.round((translated / keys.length) * 1000) / 10 : 100;
  return { total: keys.length, translated, pct, missing };
}

// Test/dev helper: drop ALL module state (active locale, injected store,
// subscribers, warn dedupe) so hermetic tests start from a clean slate.
export function resetLocale() {
  currentLocale = null;
  localeStore = null;
  localeListeners = [];
  warnedKeys.clear();
}
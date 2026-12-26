# Clip Studio UI refactoring: design and implementation handoff

Status: proposed design for review and implementation; no UI changes are delivered by this document.

## Goal and agreed direction

Make the desktop clip-editing and quiz-authoring flow easier to navigate without sacrificing the large video preview or existing functionality. The owner selected the **Timeline Studio** cutting concept and **Quiz Pairing** question concept, with the refinements below. Existing generated mockups in the conversation are visual guidance, not executable specifications; their sample names, football footage, counts and answers are illustrative. Follow the written requirements where a mock contradicts them.

Use four workflow tabs: **Import**, **Cut clips**, **Quiz questions**, and **Export**. Rename user-facing “Episode(s)” to **Clip(s)** consistently; retain existing persisted identifiers and pack terminology where necessary for compatibility. The original mock accidentally retained some episode labels.

## Baseline to review first

As observed in the checkout used for this handoff:

- `clip-studio/index.html`, `editor.js`, `editor.css`, and `timeline.js` comprise the editor. The existing page has collapsible Import, Finish & export and Quiz questions panels, an Episodes drawer, a filmstrip, fine scrub, mark start/end, Keep as episode and a More menu with range operations.
- `clip-studio/DESIGN.md` describes the current desktop-first design, accessibility, masks, AI suggestion review, project recovery and other existing behaviors. Update that design contract for approved changes rather than silently discarding its protections.
- Quiz Arena's documented pack has `media.redacted` and `media.original`; the original is used at reveal. The independent answer-video feature needs a full producer-to-player and publishing review, not just another preview.
- Existing AI routes include `/quiz/studio/ai/suggest` and an option-suggestion path; confirm current contracts and capabilities before choosing how to reuse them.

Recheck the latest main branch, open work and current behavior before implementation. The project may have changed since this document was written.

## Cutting workspace

### Navigation and available space

- Present the four stages as a horizontal tab row when expanded. Allow switching stages without losing the source, selection, draft questions, filter settings, or in-progress work.
- Let the owner **collapse the tab row vertically**. In the collapsed state remove the whole row, returning its height to the editing workspace, especially the main video. Do not replace it with another full-height toolbar or row.
- Put a compact, keyboard-accessible **Show workflow tabs** control in the existing header; when expanded offer **Hide workflow tabs**. Keep the active stage identifiable and make all stages reachable after expansion. A control in the existing header may also open a compact stage menu, but it must not consume a new row.
- Store the preference if appropriate; keep navigation discoverable at narrow widths. Preserve project title and status where practical.

### Main video, clips, and filters

- Keep the source video large; show the timeline, transport and core cutting actions without unnecessary page scrolling on a typical desktop viewport.
- Provide a collapsible **Clips** sidebar with the selected clip, its time range and duration, preview and existing management actions. Collapsing it should return horizontal space to the video; provide an obvious way to reopen it.
- Put compact filter controls under the Clips list, rather than on a dedicated row below the video. Make the selected filters and their state understandable; provide one control to turn **all selected filters** on/off for the editor preview. Toggling preview must preserve filter choices and parameters.
- Clearly distinguish preview-only bypass from export settings; if actual filter enablement for output is also offered, label and persist it separately. Ensure access to filter controls even when the Clips sidebar is collapsed, for example via a small header control.
- Retain all current filter and export options; do not assume a single selected filter if the existing pipeline supports several.

### Timeline and cutting controls

- Keep the filmstrip timeline, zoom, selected range, current position, time/frame information, play/pause and frame stepping.
- Group highly visible **Mark start** and **Mark end** buttons with editable time values and the current selection duration. Make clear that marking uses the current playhead; direct edits must validate start, end and source bounds.
- Make **Keep as clip** the prominent primary action. Expose **Remove range** and the other existing range operations accessibly, with clear meaning and undo/recovery where supported. Preserve multi-cut and transition behaviors.
- Add straightforward fine movement of **−0.1 s and +0.1 s** alongside existing ±1 s and frame steps. Keep any useful fine-scrub slider. Round or clamp seeks to valid media frames/timestamps, show actual position and verify variable-frame-rate behavior; 0.1 seconds cannot always correspond to an exact frame.
- Keep actions usable with keyboard and avoid clipping or accidental activation during text entry. At smaller viewports group or wrap controls rather than hiding essential actions.

## Quiz questions workspace

### Paired video previews

- For the selected clip, present the **filtered question clip** and the **answer/reveal video** together, preferably side by side on desktop and stacked on narrow screens. Clearly label each; each preview has its own playback state and controls.
- The answer video can be:
  1. the unfiltered equivalent of the question clip;
  2. an independently selected range anywhere in the original source, longer or shorter than the question clip; or
  3. an independently uploaded video.
- Group the answer source selector, start/end values, duration, playback and fine-scrub controls directly with the **answer** video, not in an ambiguous full-width row between sections. At minimum include ±0.1 s and play/pause; retain frame stepping and ±1 s where practical.
- Range changes operate on the answer source, not the question clip. Validate start/end and duration against that source. For uploaded media show the filename and a clear way to replace it; ensure the correct preview and export path. When a source is unavailable, show recovery guidance and prevent invalid saving rather than silently choosing another clip.
- Make preview filter state explicit. The question preview should show the actual filtered result or clearly say if rendering/preview is unavailable; do not misrepresent a source preview as filtered.

### Questions and AI

- Provide a visible **New question** action and navigation between questions. Preserve existing question types, correct-answer rules, facts, metadata, masks, difficulty, hints, validation and save behavior.
- Add **Regenerate AI answer suggestions** near the answer options. Use the latest saved or current relevant question-clip metadata and question text; make the data sent to the existing helper clear. Reuse current AI and suggestion flows where practical.
- Present generated candidates for review; do not overwrite manually edited or locked answers, the selected correct answer, or unrelated questions automatically. Handle missing metadata, no AI configuration, loading, cancellation, errors, stale results after metadata changes and offline operation. Only apply accepted suggestions.
- Preserve unsaved edits while navigating, regenerating, changing clips, reloading, or performing a safe PWA update. Surface conflicts before replacing work.

## Data, rendering and compatibility review

Before implementation, trace editor state, draft recovery, render pipeline, project format, quiz pack creation, local and cloud publishing, and solo/party players. Establish whether a new answer source or uploaded asset needs persisted metadata, storage, migration, independent rendering and transport. In particular:

- Keep existing packs playable; define defaults for older projects with no separate answer source. Verify both `media.redacted` and `media.original` are produced and resolve correctly in local, browser and cloud workflows.
- Consider source ownership, local file reattachment, upload size, supported codecs, failure recovery, asynchronous rendering and cleanup. Do not store local-only paths in a pack expected to work elsewhere.
- Independently version only modules and project formats actually changed, with a migration/backward-compatibility plan. Keep loopback-only local editing and existing offline, safety, publish and deployment gates.
- Existing PWA update checks must remain network-only on startup, foreground and reconnect, and must preserve unsaved work and exports. Do not claim a passing PR build is deployment.

## Suggested implementation sequence

1. Audit current layout, related work, model, AI flows and source-to-pack pipeline; capture baseline screenshots. Update `clip-studio/DESIGN.md` and record compatibility decisions.
2. Implement workflow tabs and vertical collapse, Clips sidebar, compact filter controls, precise scrubbing and prominent range actions. Preserve existing functionality.
3. Add paired question/answer previews and independent answer source editing; implement and test the required persistence, rendering and player/publishing changes end to end.
4. Add question creation and AI regeneration/review states while preserving manually edited and locked fields.
5. Verify and document each affected module's version, migration, tests, known limitations and release/deployment status. Coordinate with other active work; open a PR and merge only as authorized.

## Review and acceptance

- [ ] Expanded tabs navigate all four stages; collapsing removes the tab row vertically and expands the editor, and a control in the existing header restores it.
- [ ] Clips sidebar opens and closes; filter preview can be toggled without losing selected filters, and controls remain available when the sidebar is closed.
- [ ] Marking and editing endpoints, ±0.1 s / ±1 s / frame steps, keeping clips, removing ranges, undo and multiple clips work without overwriting drafts.
- [ ] Question and answer previews are clearly distinct; answer controls act only on the answer, including independent source range and upload.
- [ ] Longer, shorter and unrelated answer ranges and uploaded answer videos survive save/reload and produce playable reveal media in all supported publishing/player paths; legacy packs still work.
- [ ] New question and AI answer regeneration work with changed metadata, preserve locks and manual edits, and show review, progress and failure states.
- [ ] Keyboard focus, accessible names, contrast, reduced motion, long labels and responsive layouts are checked. Verify desktop and representative mobile widths, plus standalone PWA safe areas as applicable.
- [ ] Run relevant existing unit, integration and browser tests; add meaningful coverage for new persistence, render and interaction behavior. Capture before/after screenshots with matched viewport and fixtures; report exact commands and results, plus any untested paths.
- [ ] Verify PWA updates and offline recovery do not destroy unsaved work; report actual deployment separately from build status.

## Open implementation decisions

- Decide whether the filter toggle is strictly preview-only or also needs a separate global export enablement control; preserve selected settings in either case.
- Choose persistence and migration for uploaded answer media, including reattachment when local files are no longer available.
- Confirm how regeneration treats unsaved metadata and concurrent AI responses, and which fields are authoritative.
- Agree on default behavior for switching clips with unsaved edits and on sidebar/tab collapse persistence.

The owner requested review and implementation by another agent; this handoff itself changes documentation only and does not require a runtime version bump.

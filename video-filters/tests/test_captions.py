import cv2
import numpy as np

import captions as c

W, H = 640, 360


def grass(seed):
    rng = np.random.default_rng(seed)
    frame = np.empty((H, W, 3), np.uint8)
    frame[:] = (40, 130, 50)
    noise = rng.normal(0, 6, (H, W, 1))
    return np.clip(frame + noise, 0, 255).astype(np.uint8)


def with_caption(frame, x=int(.103 * W), text="Player (Team) v Rival"):
    out = frame.copy()
    cv2.putText(out, text, (x, int(.82 * H)), cv2.FONT_HERSHEY_DUPLEX, .9, (255, 255, 255), 2, cv2.LINE_AA)
    cv2.putText(out, "1974 World Cup", (x, int(.88 * H)), cv2.FONT_HERSHEY_DUPLEX, .5, (255, 255, 255), 1, cv2.LINE_AA)
    return out


def clip(caption_frames, **kwargs):
    """60 frames of moving grass with a caption on the given frame range."""
    return [with_caption(grass(i), **kwargs) if i in caption_frames else grass(i) for i in range(60)]


def caption_pixels(frame):
    x0, y0, x1, y1 = c.zone_box(W, H)
    zone = frame[y0:y1, x0:x1]
    return int(((zone.min(axis=2) > 200)).sum())


def test_strokes_find_white_text_but_not_grass():
    assert c.strokes(grass(0)).sum() == 0
    assert c.strokes(with_caption(grass(0))).sum() > 200


def test_caption_event_spans_the_steady_frames():
    events = c.find_captions(clip(range(10, 50)))
    assert len(events) == 1
    event = events[0]
    assert abs(event.start - 10) <= 1 and abs(event.end - 49) <= 1
    assert event.mask.sum() > 200


def test_short_flashes_are_not_captions():
    assert c.find_captions(clip(range(10, 18))) == []  # under the minimum length


def still_shapes(i):
    """Steady white shapes that are not text: a pitch line and a solid badge."""
    frame = grass(i)
    cv2.line(frame, (int(.3 * W), int(.80 * H)), (int(.75 * W), int(.86 * H)), (255, 255, 255), 2)
    cv2.rectangle(frame, (int(.12 * W), int(.80 * H)), (int(.16 * W), int(.88 * H)), (255, 255, 255), 2)
    return frame


def test_moving_white_marks_are_not_captions():
    frames = []
    for i in range(60):
        frame = grass(i)
        cv2.line(frame, (60 + 4 * i, int(.8 * H)), (300 + 4 * i, int(.85 * H)), (255, 255, 255), 3)
        frames.append(frame)
    assert c.find_captions(frames) == []


def test_hider_removes_the_caption_and_leaves_other_frames_alone():
    frames = clip(range(10, 50))
    events = c.find_captions(frames)
    hide = c.CaptionHider(events, W, H, fps=25)
    assert caption_pixels(frames[30]) > 200
    assert caption_pixels(hide(frames[30], 30)) < 10
    untouched = hide(frames[2], 2)
    assert np.array_equal(untouched, frames[2])


def test_fill_gives_a_wide_hole_the_colour_around_it():
    frame = np.zeros((80, 200, 3), np.uint8)
    frame[:] = (40, 130, 50)
    mask = np.zeros((80, 200), bool)
    mask[20:60, 20:180] = True
    frame[mask] = 255
    out = c.fill(frame, mask, sigma=3)
    assert np.abs(out[mask].astype(int) - (40, 130, 50)).max() <= 2


def test_a_recurring_caption_margin_is_learned_from_the_clip():
    # FIFA's 2026 compilations left-align captions at about 15.5% of the width.
    x = int(.155 * W)
    frames = [with_caption(grass(i), x=x) if 10 <= i < 50 or 70 <= i < 110 else grass(i) for i in range(120)]
    events = c.find_captions(frames)
    assert [(abs(e.start - s) <= 1, abs(e.end - t) <= 1) for e, (s, t) in zip(events, [(10, 49), (70, 109)])] == [(True, True)] * 2
    hide = c.CaptionHider(events, W, H, fps=25)
    assert caption_pixels(hide(frames[30], 30)) < 10 and caption_pixels(hide(frames[90], 90)) < 10


def test_a_few_steady_strokes_left_of_the_caption_do_not_move_its_edge():
    # A white-shirted player standing still beside the caption.
    x0, y0, x1, y1 = c.zone_box(W, H)
    steady = np.zeros((y1 - y0, x1 - x0), bool)
    caption_x = int(.155 * W) - x0
    steady[10:40, caption_x:caption_x + 300] = True
    steady[15:25, caption_x - 30:caption_x - 27] = True
    assert abs(c.caption_left(steady, W, H) - .155) <= .01


def test_a_still_white_blob_beside_the_caption_does_not_split_the_event():
    x = int(.155 * W)

    def at(i):
        if not (10 <= i < 50 or 70 <= i < 110):
            return grass(i)
        frame = with_caption(grass(i), x=x)
        if 15 <= i < 45:
            cv2.rectangle(frame, (x - 14, int(.80 * H)), (x - 13, int(.83 * H)), (255, 255, 255), -1)
        return frame
    events = c.find_captions([at(i) for i in range(120)])
    assert [(abs(e.start - s) <= 1, abs(e.end - t) <= 1) for e, (s, t) in zip(events, [(10, 49), (70, 109)])] == [(True, True)] * 2
    assert len(events) == 2


def test_the_fill_merges_letters_and_words_so_their_shapes_cannot_be_read():
    frames = clip(range(10, 50))
    events = c.find_captions(frames)
    assert cv2.connectedComponents(events[0].mask.astype(np.uint8))[0] - 1 > 20  # separate letters
    mask = c.CaptionHider(events, W, H, fps=25).mask(30)
    assert cv2.connectedComponents(mask.astype(np.uint8))[0] - 1 <= 3  # about one bar per line


def test_one_off_text_on_any_margin_is_a_caption():
    # A broadcaster's own lower third ("Clarence Seedorf / Real Madrid") appears once.
    for x in (int(.155 * W), int(.3 * W)):
        frames = [with_caption(grass(i), x=x) if 10 <= i < 50 else grass(i) for i in range(60)]
        events = c.find_captions(frames)
        assert len(events) == 1 and abs(events[0].start - 10) <= 1


def test_still_shapes_that_are_not_text_are_not_captions():
    frames = [still_shapes(i) for i in range(60)]
    assert c.text_like(c.strokes(frames[0]), H) is False
    assert c.find_captions(frames) == []


def with_title(frame, lines=("Nr. 5 Roberto", "Carlos"), level=232):
    """A centred two-line title card like the fan-made top-5 videos' (light grey, no outline)."""
    out = frame.copy()
    for n, text in enumerate(lines):
        (w, h), _ = cv2.getTextSize(text, cv2.FONT_HERSHEY_SIMPLEX, 1.6, 3)
        cv2.putText(out, text, ((W - w) // 2, int((.40 + .17 * n) * H)), cv2.FONT_HERSHEY_SIMPLEX, 1.6,
                    (level,) * 3, 3, cv2.LINE_AA)
    return out


def test_a_centred_title_card_is_found_and_hidden_through_its_fades():
    # Steady for 20 frames, with 15-frame fades either side (0.6 s at 25 fps).
    def at(i):
        if 25 <= i < 75:
            alpha = min(1, (i - 24) / 15, (75 - i) / 15)
            return cv2.addWeighted(with_title(grass(i)), alpha, grass(i), 1 - alpha, 0)
        return grass(i)
    frames = [at(i) for i in range(100)]
    events = c.find_captions(frames)
    assert len(events) == 1 and events[0].title
    hide = c.CaptionHider(events, W, H, fps=25)

    def text(frame, i):  # pixels that stand out from the plain grass under the card
        return int((np.abs(frame.astype(int) - grass(i)).max(axis=2) > 40).sum())
    for i in (28, 30, 50, 70, 72):
        assert text(frames[i], i) > (100 if i == 72 else 300)
        assert text(hide(frames[i], i), i) < 10
    assert np.array_equal(hide(frames[5], 5), frames[5])


def test_still_shapes_in_the_middle_are_not_title_cards():
    def at(i):
        frame = grass(i)
        cv2.circle(frame, (W // 2, H // 2), int(.15 * H), (255, 255, 255), 2)  # centre circle, still camera
        cv2.line(frame, (W // 2, int(.15 * H)), (W // 2, int(.7 * H)), (255, 255, 255), 2)
        return frame
    assert c.find_captions([at(i) for i in range(60)]) == []


def test_text_off_centre_in_the_middle_is_not_a_title_card():
    def at(i):
        frame = grass(i)
        if 10 <= i < 50:
            cv2.putText(frame, "ADVERT", (int(.05 * W), int(.3 * H)), cv2.FONT_HERSHEY_SIMPLEX, 1, (255,) * 3, 2)
        return frame
    assert c.find_captions([at(i) for i in range(60)]) == []


def test_a_title_card_after_still_clutter_is_still_found():
    # Van Basten's card: still ad boards and pitch lines are steady just before it.
    def at(i):
        frame = grass(i)
        if i < 70:
            for k in range(8):
                cv2.rectangle(frame, (20 + 70 * k, int(.15 * H)), (70 + 70 * k, int(.19 * H)), (255,) * 3, 1)
        if 30 <= i < 70:
            frame = with_title(frame, ("Nr. 4 Marco", "Van Basten"))
        return frame
    events = c.find_captions([at(i) for i in range(80)])
    assert [(e.title, abs(e.start - 30) <= 2) for e in events] == [(True, True)]


def test_a_crowd_of_small_still_blobs_is_not_a_title_card():
    rng = np.random.default_rng(1)
    spots = [(int(x), int(y)) for x, y in zip(rng.integers(40, W - 40, 120), rng.integers(int(.12 * H), int(.7 * H), 120))]

    def at(i):
        frame = grass(i)
        for x, y in spots:  # a still crowd shot: many light speckles everywhere
            cv2.rectangle(frame, (x, y), (x + 2, y + rng.integers(6, 30)), (230,) * 3, -1)
        return frame
    assert [e for e in c.find_captions([at(i) for i in range(60)]) if e.title] == []


def test_a_tinted_name_line_above_a_one_off_caption_is_hidden_too():
    # "Clarence Seedorf" in pale gold above a white "Real Madrid": only the white line is found.
    x = int(.3 * W)

    def at(i):
        frame = grass(i)
        if 10 <= i < 50:
            cv2.putText(frame, "Clarence Seedorf", (x, int(.80 * H)), cv2.FONT_HERSHEY_DUPLEX, .6, (90, 170, 200), 1, cv2.LINE_AA)
            cv2.putText(frame, "Real Madrid", (x, int(.86 * H)), cv2.FONT_HERSHEY_DUPLEX, .6, (255,) * 3, 2, cv2.LINE_AA)
        return frame
    frames = [at(i) for i in range(60)]
    events = c.find_captions(frames)
    assert len(events) == 1 and events[0].box is not None
    out = c.CaptionHider(events, W, H, fps=25)(frames[30], 30)
    name = (slice(int(.75 * H), int(.81 * H)), slice(x, x + int(.3 * W)))
    assert (np.abs(frames[30][name].astype(int) - grass(30)[name]).max(axis=2) > 40).sum() > 50
    assert (np.abs(out[name].astype(int) - grass(30)[name]).max(axis=2) > 40).sum() < 10

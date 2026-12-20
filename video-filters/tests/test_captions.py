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


def test_short_flashes_and_text_away_from_the_left_margin_are_not_captions():
    assert c.find_captions(clip(range(10, 18))) == []  # under the minimum length
    assert c.find_captions(clip(range(10, 50), x=int(.3 * W))) == []  # not at the caption margin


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


def test_one_off_text_on_an_unknown_margin_is_not_a_caption():
    frames = [with_caption(grass(i), x=int(.155 * W)) if 10 <= i < 50 else grass(i) for i in range(60)]
    assert c.find_captions(frames) == []


def test_different_margins_do_not_vouch_for_each_other():
    def at(i):
        if 10 <= i < 50: return with_caption(grass(i), x=int(.155 * W))
        if 70 <= i < 110: return with_caption(grass(i), x=int(.3 * W))
        return grass(i)
    assert c.find_captions([at(i) for i in range(120)]) == []

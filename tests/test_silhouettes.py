import numpy as np
import pytest

import silhouettes as s

GREEN = (40, 140, 40)  # BGR pitch
RED = (30, 30, 200)
WHITE_KIT = (235, 235, 235)


def pitch(h=120, w=160):
    frame = np.zeros((h, w, 3), np.uint8)
    frame[:] = GREEN
    return frame


def player(frame, x, y, w, h, kit):
    """Paint a rectangular 'player' and return its mask and box."""
    mask = np.zeros(frame.shape[:2], bool)
    mask[y:y + h, x:x + w] = True
    frame[mask] = kit
    return mask, np.array([x, y, x + w, y + h], float)


def test_grass_mask_separates_pitch_from_kit():
    frame = pitch()
    mask, _ = player(frame, 10, 10, 20, 40, RED)
    grass = s.grass_mask(frame)
    assert grass[~mask].all()
    assert not grass[mask].any()


def test_kit_feature_reflects_shirt_colour_despite_mask_leaking_onto_grass():
    frame = pitch()
    mask, box = player(frame, 10, 10, 20, 40, RED)
    mask[10:50, 30:34] = True  # mask leaks onto grass
    red = s.kit_feature(frame, mask, box)
    frame2 = pitch()
    mask2, box2 = player(frame2, 10, 10, 20, 40, WHITE_KIT)
    white = s.kit_feature(frame2, mask2, box2)
    assert red is not None and white is not None
    assert white[0] > red[0] + 20  # L channel: white kit is lighter
    assert red[1] > 30  # a channel: red is strongly positive


def test_kit_feature_none_for_empty_mask():
    frame = pitch()
    mask = np.zeros(frame.shape[:2], bool)
    assert s.kit_feature(frame, mask, np.array([0, 0, 10, 10.])) is None


def test_fit_teams_puts_lighter_kit_first_and_assigns_nearest():
    rng = np.random.default_rng(0)
    dark = rng.normal([30, 40, 20], 2, (20, 3))
    light = rng.normal([90, 0, 0], 2, (20, 3))
    centers = s.fit_teams(np.vstack([dark, light]).astype(np.float32))
    assert centers[0][0] > centers[1][0]
    assert s.nearest_team(np.array([88, 1, 0.]), centers) == 0
    assert s.nearest_team(np.array([32, 38, 21.]), centers) == 1


def test_fit_teams_ignores_small_officials_cluster():
    rng = np.random.default_rng(1)
    lime = rng.normal([78, -35, 37], 2, (40, 3))
    white = rng.normal([76, -4, 0], 2, (40, 3))
    referees = rng.normal([25, 0, 3], 2, (12, 3))  # 13 % of samples
    centers = s.fit_teams(np.vstack([lime, white, referees]).astype(np.float32))
    assert sorted(round(c) for c in centers[:, 1]) == [-35, -4]


def test_fit_teams_keeps_two_clusters_when_third_is_large():
    rng = np.random.default_rng(2)
    a = rng.normal([20, 8, -3], 2, (40, 3))
    a_other_shot = rng.normal([41, 12, 19], 2, (30, 3))  # same team, other lighting
    b = rng.normal([57, -19, -2], 2, (35, 3))
    centers = s.fit_teams(np.vstack([a, a_other_shot, b]).astype(np.float32))
    assert round(centers[0][1]) == -19  # lighter team is the cyan one
    assert 25 < centers[1][0] < 35  # the other merges both shots


def test_fit_teams_needs_enough_samples():
    with pytest.raises(ValueError):
        s.fit_teams(np.zeros((2, 3), np.float32))


def test_team_votes_follow_majority_per_track():
    votes = s.Votes()
    for team in (1, 1, 0, 1):
        votes.add(7, team)
    votes.add(8, 0)
    assert votes.team(7) == 1
    assert votes.team(8) == 0
    assert votes.team(99) is None
    assert votes.team(None) is None


def test_on_pitch_requires_grass_around_feet():
    frame = pitch()
    mask, box = player(frame, 60, 20, 16, 50, RED)
    assert s.on_pitch(mask, box, s.grass_mask(frame))
    stands = np.full_like(frame, 90)
    mask2, box2 = player(stands, 60, 20, 16, 50, RED)
    assert not s.on_pitch(mask2, box2, s.grass_mask(stands))


def test_render_draws_teams_nearest_on_top_and_ball():
    h, w = 120, 160
    far = np.zeros((h, w), bool)
    far[10:60, 40:60] = True
    near = np.zeros((h, w), bool)
    near[30:80, 50:70] = True
    people = [
        (near, np.array([50, 30, 70, 80.]), 1),  # listed first but nearer
        (far, np.array([40, 10, 60, 60.]), 0),
    ]
    out = s.render_frame(np.full((h, w), 128, np.uint8), people, ball=(105, 105, 5))
    assert out.dtype == np.uint8 and out.shape == (h, w)
    assert out[20, 45] == s.WHITE  # far player, team 0
    assert out[50, 55] == s.BLACK  # overlap: nearer black player wins
    assert out[5, 5] == 128
    assert out[105, 105] == s.WHITE  # ball centre
    assert out[100, 105] < 64  # dark (anti-aliased) ball outline


def test_background_modes():
    frame = pitch()
    assert (s.background(frame, "gray") == s.GRAY).all()
    soft = s.background(frame, "blur")
    assert soft.shape == frame.shape[:2]
    assert soft.min() > 40 and soft.max() < 215


def test_box_iou():
    iou = s.box_iou([[0, 0, 10, 10]], [[0, 0, 10, 10], [5, 0, 15, 10], [20, 20, 30, 30]])
    assert iou[0] == pytest.approx([1, 1 / 3, 0])


def test_iou_tracker_keeps_ids_through_motion_and_short_gaps():
    tracker = s.IoUTracker(min_iou=.3, max_age=3)
    a, b = [0, 0, 10, 20], [50, 0, 60, 20]
    first = tracker.update([a, b])
    assert len(set(first)) == 2
    assert tracker.update([[2, 0, 12, 20], [50, 1, 60, 21]]) == first  # small moves
    assert tracker.update([]) == []  # both missed for a frame
    assert tracker.update([[52, 1, 62, 21]]) == [first[1]]  # b comes back
    new = tracker.update([[200, 0, 210, 20]])
    assert new[0] not in first  # unrelated box gets a fresh id


def test_iou_tracker_never_gives_two_boxes_one_id():
    tracker = s.IoUTracker()
    (only,) = tracker.update([[0, 0, 10, 20]])
    ids = tracker.update([[0, 0, 10, 20], [1, 0, 11, 20]])
    assert ids[0] == only and ids[1] != only


def test_is_cut():
    dark = np.zeros((36, 64), np.float32)
    assert not s.is_cut(None, dark)
    assert not s.is_cut(dark, dark + 5)
    assert s.is_cut(dark, dark + 100)


def test_tracker_matches_against_motion_prediction():
    tracker = s.IoUTracker(min_iou=.3)
    ids = [tracker.update([[x, 0, x + 10, 20]])[0] for x in (0, 3, 6)]  # 3 px/frame
    assert len(set(ids)) == 1
    tracker.update([])  # missed for one frame
    # Now at x=12: the stale box at x=6 overlaps only IoU 0.25, the predicted one far more.
    assert s.box_iou([[12, 0, 22, 20]], [[6, 0, 16, 20]])[0, 0] < .3
    assert tracker.update([[12, 0, 22, 20]]) == [ids[0]]


def test_tracker_coasts_only_established_tracks_for_a_few_frames():
    tracker = s.IoUTracker()
    for _ in range(3):
        (steady,) = tracker.update([[0, 0, 10, 20]])
    tracker.update([[0, 0, 10, 20], [100, 0, 110, 20]])  # plus a one-hit track
    tracker.update([])  # both missed
    coasting = dict(tracker.coasting(max_gap=2, min_hits=3))
    assert list(coasting) == [steady]  # the one-hit track is not held
    tracker.update([])
    tracker.update([])
    assert tracker.coasting(max_gap=2, min_hits=3) == []


def blob(shape, x, y, w=12, h=30):
    mask = np.zeros(shape, bool)
    mask[y:y + h, x:x + w] = True
    return mask, np.array([x, y, x + w, y + h], float)


def test_shape_memory_removes_single_frame_speckle_and_follows_motion():
    memory = s.ShapeMemory()
    shape = (80, 120)
    for x in (20, 22):
        mask, box = blob(shape, x, 20)
        memory.observe(1, mask, box, 0)
    mask, box = blob(shape, 24, 20)
    noisy = mask.copy()
    noisy[35, 37] = True  # one-frame speck sticking out of the side
    out = memory.observe(1, noisy, box, 0)
    assert not out[35, 37]
    assert out[35, 25:34].all()  # body is solid at the new position
    assert not out[35, 21]  # nothing left behind at the old position


def test_shape_memory_holds_shape_at_predicted_box():
    memory = s.ShapeMemory()
    mask, box = blob((80, 120), 20, 20)
    memory.observe(5, mask, box, 1)
    held_mask, held_box, team = memory.held(5, box + [30, 0, 30, 0], (80, 120))
    assert team == 1
    assert held_mask[35, 55] and not held_mask[35, 25]
    assert memory.held(6, box, (80, 120)) is None


def test_ball_trajectory_fills_gaps_and_ignores_lone_false_positives():
    candidates = [[] for _ in range(30)]
    for t in (0, 1, 2, 10, 11, 12):  # real ball moving 5 px/frame, missed for frames 3-9
        candidates[t].append((10 + 5 * t, 50, 8, .4))
    candidates[5].append((300, 300, 8, .1))  # lone weak false positive
    track = s.ball_trajectory(candidates, max_gap=10, extend=2)
    for t in range(0, 13):
        assert track[t][0] == pytest.approx(10 + 5 * t, abs=1.5)  # including the filled gap
    assert all(abs(track[t][1] - 50) < 1e-6 for t in track)  # never jumps to the false positive
    assert 13 in track and 14 in track and 15 not in track  # held 2 frames after the last sighting
    assert track[0][2] == pytest.approx(4)  # radius is half the size


def test_ball_trajectory_does_not_bridge_long_gaps_or_cuts():
    candidates = [[] for _ in range(60)]
    for t in (0, 1, 2, 40, 41, 42):
        candidates[t].append((100, 100, 8, .5))
    assert 20 not in s.ball_trajectory(candidates, max_gap=25, extend=0)  # 37-frame gap is too long
    for t in (3, 4, 5):
        candidates[t].append((100, 100, 8, .5))
    for t in (6, 7, 8):
        candidates[t].append((100, 100, 8, .5))
    track = s.ball_trajectory(candidates, cuts=[6], max_gap=25, extend=0)
    assert 5 in track and 6 in track  # each shot keeps its own sightings


def test_ball_trajectory_prefers_the_stronger_path_over_an_interleaved_one():
    candidates = [[] for _ in range(10)]
    for t in range(10):
        candidates[t].append((10 + 4 * t, 40, 6, .5))
        if t % 2 == 0:
            candidates[t].append((200, 200, 6, .1))  # weak static blob, every other frame
    track = s.ball_trajectory(candidates, extend=0)
    assert all(abs(track[t][1] - 40) < 1e-6 for t in range(10))


def test_shape_memory_settles_an_edge_that_flips_every_frame():
    memory = s.ShapeMemory()
    shape = (80, 120)
    states = []
    for i in range(10):
        mask, box = blob(shape, 20, 20)
        if i % 2 == 0:
            mask[30:36, 32:36] = True  # a 6x4 bump on the right edge, present every other frame
        states.append(memory.observe(1, mask, box, 0)[33, 33])
    assert len(set(states[3:])) == 1  # settles to one state instead of flipping


def test_ball_on_grass_rejects_logo_off_the_pitch():
    frame = pitch()
    frame[:, 100:] = 90  # gray overlay strip on the right
    grass = s.grass_mask(frame)
    assert s.ball_on_grass(np.array([40, 40, 46, 46.]), grass)
    assert not s.ball_on_grass(np.array([130, 40, 136, 46.]), grass)


def uniform_flow(shape, dx, dy):
    """Backward flow for a scene moving by (dx, dy) per frame."""
    flow = np.zeros((*shape, 2), np.float32)
    flow[..., 0], flow[..., 1] = -dx, -dy
    return flow


def test_shape_memory_uses_flow_to_follow_a_moving_player():
    memory = s.ShapeMemory()
    shape = (80, 120)
    mask, box = blob(shape, 20, 20)
    memory.observe(1, mask, box, 0)
    # Player moved 6 px right; with flow the old outline lands exactly on the new one.
    mask, box = blob(shape, 26, 20)
    out = memory.observe(1, mask, box, 0, uniform_flow(shape, 6, 0))
    assert out[35, 27:37].all() and not out[35, 22]


def test_held_carries_a_lost_player_along_the_flow():
    memory = s.ShapeMemory()
    shape = (80, 120)
    mask, box = blob(shape, 20, 20)
    memory.observe(3, mask, box, 1)
    for step in range(1, 4):  # detector loses the player while the scene moves 5 px/frame
        held_mask, held_box, team = memory.held(3, box, shape, uniform_flow(shape, 5, 0))
    assert team == 1
    assert held_box[0] == pytest.approx(35)
    assert held_mask[35, 40] and not held_mask[35, 25]


def test_tracker_follow_moves_a_coasting_track():
    tracker = s.IoUTracker()
    for _ in range(3):
        (track,) = tracker.update([[0, 0, 10, 20]])
    tracker.update([])
    tracker.follow(track, [30, 0, 40, 20])
    assert tracker.update([[31, 0, 41, 20]]) == [track]

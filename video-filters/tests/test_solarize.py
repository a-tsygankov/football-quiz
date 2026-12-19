import numpy as np
import pytest

import solarize as z


def test_curve_has_dark_notch_at_grass_and_light_shoulders():
    lut = z.curve_lut()
    gray = lut[:, 1].astype(int)
    assert lut.shape == (256, 3) and lut.dtype == np.uint8
    assert gray.argmin() in range(88, 97)  # notch at the grass brightness
    assert gray[92] < 35
    assert gray[20] > 140 and gray[255] > 200  # darker and brighter than grass both turn light
    assert (lut[:, 0].astype(int) - gray)[:180].min() >= 6  # cool tint


def test_moving_the_pivot_moves_the_notch_and_keeps_the_ends():
    for pivot in (70, 92, 120):
        gray = z.curve_lut(pivot)[:, 1].astype(int)
        assert abs(int(gray.argmin()) - pivot) <= 4
        assert gray[0] == z.curve_lut()[0, 1] and gray[255] == z.curve_lut()[255, 1]


def test_apply_maps_grass_dark_and_white_line_light():
    frame = np.zeros((4, 4, 3), np.uint8)
    frame[:2] = (40, 140, 40)  # grass, luma ~ 98
    frame[2:] = (250, 250, 250)  # white line
    out = z.apply(frame, z.curve_lut())
    assert out.shape == frame.shape
    assert out[0, 0, 1] < 40
    assert out[3, 3, 1] > 200


def test_grass_luma_needs_visible_grass():
    frame = np.full((10, 10, 3), 90, np.uint8)
    assert z.grass_luma(frame) is None
    frame[:] = (40, 140, 40)
    assert z.grass_luma(frame) == pytest.approx(98, abs=2)


def test_pitch_luma_falls_back_to_main_tone_for_black_and_white_footage():
    rng = np.random.default_rng(0)
    frame = np.clip(rng.normal(120, 4, (90, 160)), 0, 255).astype(np.uint8)  # gray pitch
    frame[50:70, 40:50] = 230  # a white-shirted player
    bw = np.repeat(frame[:, :, None], 3, axis=2)
    assert z.pitch_luma(bw) == pytest.approx(120, abs=3)
    crowd = np.zeros((90, 160, 3), np.uint8)
    crowd[::2] = (30, 30, 200)
    crowd[1::2] = (200, 40, 30)  # colourful, no grass
    assert z.pitch_luma(crowd) is None


def test_pre_blur_removes_grain_flicker_in_the_notch():
    rng = np.random.default_rng(1)
    grass = np.clip(rng.normal(92, 12, (60, 60)), 0, 255).astype(np.uint8)
    frame = np.repeat(grass[:, :, None], 3, axis=2)
    lut = z.curve_lut()
    rough = z.apply(frame, lut)[:, :, 1].std()
    smooth = z.apply(frame, lut, sigma=2)[:, :, 1].std()
    assert smooth < rough / 2
    assert z.default_sigma(1920, 1080) == pytest.approx(2.1)

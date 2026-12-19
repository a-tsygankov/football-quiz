import split_chapters as sc


def test_slug():
    assert sc.slug("Modern attacking brilliance") == "modern-attacking-brilliance"
    assert sc.slug("Turning points & upsets!") == "turning-points-upsets"
    assert sc.slug("???") == "chapter"


def test_chapter_spans_run_to_next_start_and_video_end():
    chapters = [{"start": 67.2, "title": "B"}, {"start": 0, "title": "A"}, {"start": 370.64, "title": "C"}]
    spans = sc.chapter_spans(chapters, 385.99)
    assert spans == [(1, 0, 67.2, "01-a"), (2, 67.2, 370.64, "02-b"), (3, 370.64, 385.99, "03-c")]


def test_chapter_spans_skip_chapters_past_the_end():
    assert sc.chapter_spans([{"start": 0, "title": "A"}, {"start": 50, "title": "B"}], 40) == [(1, 0, 40, "01-a")]

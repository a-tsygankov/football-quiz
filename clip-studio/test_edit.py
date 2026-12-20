import unittest
import numpy as np
from app import edit_plan, blend, output_dimensions, RESOLUTIONS

class EditTests(unittest.TestCase):
    def test_resolution_uses_cropped_short_edge(self):
        self.assertEqual(output_dimensions(202,192,144),(152,144))
        self.assertEqual(output_dimensions(192,202,144),(144,152))
        self.assertEqual(output_dimensions(200,192,144),(150,144))
        self.assertEqual(output_dimensions(194,194,'original'),(194,194))
        self.assertEqual(output_dimensions(322,288,144),(162,144))  # 161 pixels
        for edge in RESOLUTIONS:
            self.assertEqual(output_dimensions(4320,2160,edge),(edge*2,edge))
        for invalid in (None, '144', 143, 144.0, True, 240):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                output_dimensions(200,192,invalid)
    def test_multiple_cuts(self):
        ranges,joins=edit_plan({'segments':[{'start':0,'end':5},{'start':8,'end':14,'transition':{'kind':'dissolve','duration':.5}},{'start':20,'end':25}]},30,900)
        self.assertEqual(ranges,[(0,150),(240,420),(600,750)])
        self.assertEqual(joins,[('dissolve',15),('cut',0)])
        self.assertEqual(sum(b-a for a,b in ranges)-sum(n for _,n in joins),465)
    def test_overlapping(self):
        with self.assertRaises(ValueError):
            edit_plan({'segments':[{'start':0,'end':5},{'start':4,'end':6}]},30,900)
    def test_consumed_segment(self):
        with self.assertRaises(ValueError):
            edit_plan({'segments':[{'start':0,'end':1},{'start':2,'end':4,'transition':{'kind':'dissolve','duration':1}}]},30,900)
    def test_transitions(self):
        a=np.full((4,8,3),100,np.uint8); b=np.full_like(a,200)
        for kind in ['dissolve','dip-black','wipe-left']:
            np.testing.assert_array_equal(blend(a,b,kind,0),a)
            np.testing.assert_array_equal(blend(a,b,kind,1),b)
        self.assertTrue(np.all(blend(a,b,'dissolve',.5)==150))
        self.assertTrue(np.all(blend(a,b,'dip-black',.5)==0))
        self.assertTrue(np.all(blend(a,b,'wipe-left',.5)[:,:4]==200))
if __name__=='__main__': unittest.main()

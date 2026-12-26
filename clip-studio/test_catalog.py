import io, json, os, shutil, subprocess, tempfile, unittest, unittest.mock, urllib.parse
from pathlib import Path
from types import SimpleNamespace
import catalog, ai_helper
from app import app

def claim(qid=None, time=None, qualifiers=None):
    value={'id':qid} if qid else {'time':time}
    c={'mainsnak':{'datavalue':{'value':value}}}
    if qualifiers: c['qualifiers']=qualifiers
    return c

def label(text): return {'labels':{'en':{'value':text}}}

# Recorded shapes of wbsearchentities, wbgetentities and SPARQL answers, trimmed to what the parser reads.
ENTITIES={
    'Q100':{**label('Test Striker'),'aliases':{'en':[{'value':'T. Striker'}]},'sitelinks':{str(i):{} for i in range(90)},'claims':{
        'P106':[claim('Q937857')],'P1532':[claim('Q55')],'P413':[claim('Q280658')],'P569':[claim(time='+1990-04-01T00:00:00Z')],
        'P54':[claim('Q200',qualifiers={'P580':[claim(time='+2008-00-00T00:00:00Z')],'P582':[claim(time='+2015-00-00T00:00:00Z')]}),
               claim('Q201',qualifiers={'P580':[claim(time='+2015-00-00T00:00:00Z')]}),
               claim('Q202',qualifiers={'P580':[claim(time='+2004-00-00T00:00:00Z')],'P582':[claim(time='+2005-00-00T00:00:00Z')]})]}},
    'Q101':{**label('Test Striker (film)'),'claims':{'P31':[claim('Q11424')]}},
    'Q300':{**label('Testland national association football team'),'sitelinks':{},'claims':{'P31':[claim('Q135408445')],'P17':[claim('Q55')],'P463':[claim('Q35572')]}},
    'Q55':label('Testland'),'Q280658':label('forward'),'Q200':label('Test City F.C.'),'Q202':label('Testland national under-21 football team'),'Q201':label('Testland national association football team'),'Q35572':label('UEFA'),
}

def fake_get(url, timeout=15):
    q=urllib.parse.parse_qs(urllib.parse.urlparse(url).query)
    if 'query' in q:
        return {'results':{'bindings':[
            {'p':{'value':'http://www.wikidata.org/entity/Q110'},'pLabel':{'value':'Test Teammate'},'nation':{'value':'Testland'},
             'positions':{'value':'centre-forward|winger'},'from':{'value':'2010-01-01T00:00:00Z'},'to':{'value':'2014-01-01T00:00:00Z'},'links':{'value':'20'}},
            {'p':{'value':'http://www.wikidata.org/entity/Q100'},'pLabel':{'value':'Test Striker'},'links':{'value':'90'}},
        ]}}
    if q['action']==['wbsearchentities']:
        return {'search':[{'id':'Q101','description':'2019 film'},{'id':'Q102'},{'id':'Q100','description':'Testland association football player'}] if 'Striker' in q['search'][0] else [{'id':'Q300'}] if 'Testland' in q['search'][0] else []}
    return {'entities':{i:ENTITIES[i] for i in q['ids'][0].split('|') if i in ENTITIES}}

class CatalogTest(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.env=unittest.mock.patch.dict(os.environ,{'QUIZ_PACKS_DIR':self.tmp.name}); self.env.start()
        self.client=app.test_client()
    def tearDown(self):
        self.env.stop(); self.tmp.cleanup()

    def test_wikidata_player_is_parsed_into_a_catalog_entity(self):
        p=catalog.Wikidata(fake_get).lookup('Test Striker','player')
        self.assertEqual(p['name'],'Test Striker')
        # The film is skipped; the under-21 stint neither counts as a team nor starts the career.
        self.assertEqual((p['position'],p['nationality'],p['born'],p['active'],p['fame']),('FW','Testland',1990,[2008,None],5))
        self.assertEqual(p['teams'],[{'name':'Test City','from':2008,'to':2015,'wikidata':'Q200'},{'name':'Testland','from':2015,'wikidata':'Q201'}])

    def test_common_team_names(self):
        for label,name in (('Arsenal F.C.','Arsenal'),('AFC Ajax','Ajax'),('FC Barcelona','Barcelona'),('Real Madrid CF','Real Madrid'),('AC Milan','AC Milan'),('Netherlands national association football team','Netherlands')):
            self.assertEqual(catalog.short_team(label),name)

    def test_national_team_name_and_confederation(self):
        t=catalog.Wikidata(fake_get).lookup('Testland','team')
        self.assertEqual((t['name'],t['kind'],t['confederation'],t['country']),('Testland','national','UEFA','Testland'))

    def test_not_found_and_unreachable(self):
        with self.assertRaises(catalog.LookupError_): catalog.Wikidata(fake_get).lookup('Nobody','player')
        def down(url,timeout=15): raise catalog.Unreachable('Wikidata could not be reached')
        with unittest.mock.patch.object(catalog,'http_json',down):
            r=self.client.post('/quiz/studio/catalog/lookup',json={'name':'Unknown Person','type':'player'})
            self.assertEqual(r.status_code,502)
            self.assertIn('could not be reached',r.get_json()['error'])

    def test_lookup_caches_player_and_teammates_and_catalog_serves_them(self):
        with unittest.mock.patch.object(catalog,'http_json',fake_get):
            r=self.client.post('/quiz/studio/catalog/lookup',json={'name':'Test Striker','type':'player','expand':True})
        self.assertEqual(r.status_code,200,r.get_json())
        self.assertEqual(r.get_json()['added'],2)
        cache=json.loads((Path(self.tmp.name)/'entities-cache.json').read_text())
        self.assertEqual({e['name'] for e in cache['entities']},{'Test Striker','Test Teammate'})
        mate=next(e for e in cache['entities'] if e['name']=='Test Teammate')
        self.assertEqual((mate['position'],mate['active'],mate['teams'][0]['name']),('FW',[2010,2014],'Test City'))
        # A second lookup is answered from the cache, without Wikidata.
        with unittest.mock.patch.object(catalog,'http_json',lambda *a,**k:self.fail('network used')):
            r=self.client.post('/quiz/studio/catalog/lookup',json={'name':'T. Striker','type':'player'})
            self.assertEqual(r.get_json()['entity']['name'],'Test Striker')
        d=self.client.get('/quiz/studio/catalog').get_json()
        self.assertTrue(any(e['name']=='Test Teammate' for e in d['entities']))
        self.assertTrue(any(e['name']=='Dennis Bergkamp' for e in d['entities']))
        self.assertEqual(d['rulesOrigin'],'repo')

    def test_local_rules_override(self):
        (Path(self.tmp.name)/'distractors.json').write_text(json.dumps({'format':'football-quiz/distractor-rules','formatVersion':1,'minScore':1,'rules':[]}))
        d=self.client.get('/quiz/studio/catalog').get_json()
        self.assertEqual((d['rulesOrigin'],d['rules']['minScore']),('local',1))

    def test_rate_limit_retries_then_explains(self):
        import urllib.error
        calls=[]
        def limited(req,timeout=15):
            calls.append(req.get_header('User-agent'))
            raise urllib.error.HTTPError(req.full_url,429,'Too Many Requests',{'Retry-After':'1'},None)
        with unittest.mock.patch('urllib.request.urlopen',limited), unittest.mock.patch('time.sleep') as sleep:
            with self.assertRaisesRegex(catalog.Unreachable,'limiting requests'): catalog.http_json('https://www.wikidata.org/w/api.php')
        self.assertEqual(len(calls),3); self.assertEqual(sleep.call_count,2)
        self.assertEqual(calls[0],catalog.USER_AGENT)

    def test_user_agent_names_only_the_tool(self):
        self.assertEqual(catalog.USER_AGENT,'ClipStudio/0.8 (local football quiz authoring tool)')

class AiSanitizeTest(unittest.TestCase):
    def test_picks_come_only_from_the_pool_and_never_the_answer(self):
        d={'facts':[{'kind':'scorer','value':'Dennis Bergkamp'}],'questions':[{'kind':'scorer','prompt':'Who scored?'}],
           'pools':{'scorer':['Ruud Gullit','Marc Overmars','Patrick Kluivert']}}
        raw={'facts':[{'kind':'scorer','value':'Dennis Bergkamp','confidence':'high','evidence':'title'},{'kind':'nonsense','value':'x','confidence':'low','evidence':''}],
             'intro':'A late winner.','reveal':'Bergkamp, 90th minute.','prompts':[{'kind':'scorer','prompt':'Who scored this one?'},{'kind':'year','prompt':'Not asked'}],
             'picks':[{'kind':'scorer','labels':['ruud gullit','Lionel Messi','Dennis Bergkamp','Marc Overmars'],'reason':'Dutch forwards'}],'notes':''}
        out=ai_helper.sanitize(raw,d)
        self.assertEqual([f['kind'] for f in out['facts']],['scorer'])
        self.assertNotIn('eventType',out)
        self.assertEqual(ai_helper.sanitize({**raw,'eventType':'save'},d)['eventType'],'save')
        self.assertNotIn('eventType',ai_helper.sanitize({**raw,'eventType':'corner'},d))
        self.assertEqual(out['picks'][0]['labels'],['Ruud Gullit','Marc Overmars'])
        self.assertEqual(out['prompts'],[{'kind':'scorer','prompt':'Who scored this one?'}])

    def test_open_pools_accept_values_in_the_answers_style(self):
        d={'facts':[{'kind':'year','value':'1998'},{'kind':'final-score','value':'2–1'},{'kind':'scorer','value':'Dennis Bergkamp'}],
           'questions':[{'kind':'year'},{'kind':'final-score'},{'kind':'scorer'}],
           'pools':{'year':{'open':True,'candidates':[{'label':'1994','about':'tournament cycle'}]},
                    'final-score':{'open':True,'candidates':[]},
                    'scorer':{'open':True,'candidates':[{'label':'Marc Overmars','about':'FW'}]}}}
        raw={'picks':[{'kind':'year','options':[{'label':'1994','why':'previous World Cup'},{'label':'2002','why':'next'},{'label':'98','why':'bad'},{'label':'1998','why':'answer'},{'label':'2990','why':'future'}]},
                      {'kind':'final-score','options':[{'label':'1-1','why':'draw'},{'label':'two-one','why':'x'}]},
                      {'kind':'scorer','options':[{'label':'marc overmars','why':'Dutch winger'},{'label':'Patrick Kluivert','why':'Dutch striker'},{'label':'D. Bergkamp ','why':'x'},{'label':'dennis bergkamp','why':'answer'}]}]}
        picks={p['kind']:p['options'] for p in ai_helper.sanitize(raw,d)['picks']}
        self.assertEqual([(o['label'],o['inPool']) for o in picks['year']],[('1994',True),('2002',False)])
        self.assertEqual([o['label'] for o in picks['final-score']],['1–1'])
        self.assertEqual([(o['label'],o['inPool'],o['why']) for o in picks['scorer']][:2],[('Marc Overmars',True,'Dutch winger'),('Patrick Kluivert',False,'Dutch striker')])

    def test_prompt_lists_candidates_with_what_the_catalog_knows_and_the_other_questions(self):
        d={'sourceTitle':'Best Goals','facts':[{'kind':'scorer','value':'Dennis Bergkamp'}],
           'questions':[{'kind':'scorer','prompt':'Who scored?','options':['Dennis Bergkamp','Marc Overmars']},{'kind':'teams','prompt':'Which teams?','options':['Netherlands v Argentina','Brazil v Argentina']}],
           'pools':{'scorer':{'open':True,'candidates':[{'label':'Marc Overmars','about':'FW; Netherlands; fame 4/5'}]}}}
        text=ai_helper.build_prompt(d,[(1.0,'x')])[-1]['text']
        self.assertIn('Marc Overmars (FW; Netherlands; fame 4/5)',text)
        self.assertIn('Options now: Netherlands v Argentina | Brazil v Argentina',text)
        self.assertIn('open: pick from these or write your own',text)
        self.assertNotIn("form's default",text)
        self.assertIn("Event type: goal (the form's default",ai_helper.build_prompt({**d,'eventType':'goal','eventChosen':False},[(1.0,'x')])[-1]['text'])
        self.assertIn('as famous as the correct answer',ai_helper.SYSTEM)

    def test_options_keep_the_designers_choices_and_check_concerns(self):
        d={'kind':'scorer','facts':[{'kind':'scorer','value':'Dennis Bergkamp'}],
           'questions':[{'kind':'scorer','prompt':'Who scored?','options':['Dennis Bergkamp','Pelé','Marc Overmars']}],
           'pool':{'open':False,'candidates':[{'label':'Ruud Gullit'},{'label':'Patrick Kluivert'},{'label':'Marc Overmars'}]},'keep':['Marc Overmars']}
        raw={'options':[{'label':'Marc Overmars','why':'kept'},{'label':'Ruud Gullit','why':'Dutch'},{'label':'Lionel Messi','why':'not in pool'},{'label':'Patrick Kluivert','why':'Dutch striker'}],
             'concerns':[{'label':'pelé','why':'different era'},{'label':'Dennis Bergkamp','why':'answer'},{'label':'Zidane','why':'not an option'}]}
        out=ai_helper.sanitize_options(raw,d)
        self.assertEqual([o['label'] for o in out['options']],['Ruud Gullit','Patrick Kluivert'])
        self.assertEqual(out['concerns'],[{'label':'Pelé','why':'different era'}])
        text=ai_helper.options_prompt(d)[0]['text']
        self.assertIn('The correct answer is: Dennis Bergkamp',text)
        self.assertIn('The designer keeps: Marc Overmars',text)

class AiOptionsEndpointTest(unittest.TestCase):
    def test_options_endpoint_is_text_only_and_reviewed(self):
        client=app.test_client(); seen={}
        reply=json.dumps({'options':[{'label':'2002','why':'next World Cup'},{'label':'1998','why':'answer'}],'concerns':[]})
        body={'kind':'year','facts':[{'kind':'year','value':'1998'}],'questions':[{'kind':'year','prompt':'Which year?','options':['1998','1994']}],
              'pool':{'open':True,'candidates':[{'label':'1994'}]},'keep':['1994'],'count':2}
        with use_provider('gemini',key='AIza-test'), unittest.mock.patch.object(ai_helper,'gemini_post',gemini_reply(reply,seen=seen)):
            r=client.post('/quiz/studio/ai/options',json=body)
        self.assertEqual(r.status_code,200,r.get_json())
        self.assertEqual([o['label'] for o in r.get_json()['options']],['2002'])
        parts=seen['body']['contents'][0]['parts']
        self.assertEqual([p for p in parts if 'inlineData' in p],[])
        self.assertEqual(seen['body']['generationConfig']['responseJsonSchema'],ai_helper.OPTIONS_SCHEMA)
        r=client.post('/quiz/studio/ai/options',json={**body,'facts':[]})
        self.assertEqual(r.status_code,400)

def fake_client(text=None, stop='end_turn', error=None, seen=None):
    def create(**kw):
        if seen is not None: seen.update(kw)
        if error: raise error
        return SimpleNamespace(stop_reason=stop,model=kw['model'],content=[SimpleNamespace(type='thinking'),SimpleNamespace(type='text',text=text or '{}')])
    return lambda: SimpleNamespace(beta=SimpleNamespace(messages=SimpleNamespace(create=create)))

def use_provider(provider, key=''):
    """Points the helper at a temporary settings file for one test."""
    tmp=tempfile.NamedTemporaryFile('w',suffix='.env',delete=False)
    tmp.write(f'AI_PROVIDER={provider}\nGEMINI_API_KEY={key}\n'); tmp.close()
    env={'AI_CONFIG_FILE':tmp.name,'AI_PROVIDER':'','GEMINI_API_KEY':'','GOOGLE_API_KEY':'','GEMINI_MODEL':''}
    return unittest.mock.patch.dict(os.environ,env)

class AiSettingsTest(unittest.TestCase):
    def test_gemini_is_the_default_and_reads_the_local_file(self):
        with use_provider('',key='AIza-test'):
            cfg=ai_helper.settings()
        self.assertEqual((cfg['provider'],cfg['gemini_key'],cfg['gemini_model']),('gemini','AIza-test',ai_helper.GEMINI_MODEL))
        with use_provider('gemini'):
            st=ai_helper.status()
        self.assertEqual((st['available'],st['label']),(False,'Gemini'))
        self.assertIn('ai.local.env',st['reason'])

    def test_environment_wins_over_the_file(self):
        with use_provider('gemini',key='from-file'), unittest.mock.patch.dict(os.environ,{'GEMINI_API_KEY':'from-env','AI_PROVIDER':'claude'}):
            cfg=ai_helper.settings()
        self.assertEqual((cfg['provider'],cfg['gemini_key']),('claude','from-env'))

def gemini_reply(text='{}', status=200, finish='STOP', seen=None, error=None):
    def post(url, body, key):
        if seen is not None: seen.update(url=url,body=body,key=key)
        if error: raise error
        if status!=200: return status,{'error':{'message':text}}
        return 200,{'modelVersion':'gemini-3.8-flash-001','candidates':[{'finishReason':finish,'content':{'parts':[{'text':'thinking','thought':True},{'text':text}]}}]}
    return post

@unittest.skipUnless(shutil.which('ffmpeg'), 'FFmpeg required')
class AiEndpointTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.client=app.test_client()
        with tempfile.TemporaryDirectory() as tmp:
            video=Path(tmp)/'fixture.mp4'
            subprocess.run(['ffmpeg','-v','error','-y','-f','lavfi','-i','testsrc=size=1280x720:rate=25','-t','4','-c:v','libx264','-pix_fmt','yuv420p',str(video)],check=True)
            cls.key=cls.client.post('/import',data={'file':(io.BytesIO(video.read_bytes()),'Best Goals.mp4')}).get_json()['id']

    def body(self):
        return {'id':self.key,'start':1,'end':3,'sourceTitle':'Best Goals','eventType':'goal','facts':[],'questions':[{'kind':'scorer','prompt':'Who scored?'}],'pools':{'scorer':['Ruud Gullit']}}

    def test_gemini_sends_frames_and_schema_with_the_key_in_a_header(self):
        seen={}
        reply=json.dumps({'facts':[{'kind':'year','value':'1998','confidence':'medium','evidence':'scoreboard'}],'intro':'Watch the first touch.','reveal':'x','prompts':[],'picks':[{'kind':'scorer','options':[{'label':'Ruud Gullit','why':'r'},{'label':'Lionel Messi','why':'r'}]}],'notes':''})
        with use_provider('gemini',key='AIza-test'), unittest.mock.patch.object(ai_helper,'gemini_post',gemini_reply(reply,seen=seen)):
            r=self.client.post('/quiz/studio/ai/suggest',json=self.body())
        self.assertEqual(r.status_code,200,r.get_json())
        d=r.get_json()
        self.assertEqual((d['model'],len(d['frames']),d['facts'][0]['value'],d['picks'][0]['labels']),('gemini-3.8-flash-001',4,'1998',['Ruud Gullit']))
        self.assertEqual(seen['key'],'AIza-test'); self.assertNotIn('AIza',seen['url'])
        self.assertIn('/models/gemini-3.8-flash:generateContent',seen['url'])
        cfg=seen['body']['generationConfig']
        self.assertEqual((cfg['responseMimeType'],cfg['responseJsonSchema']),('application/json',ai_helper.SCHEMA))
        parts=seen['body']['contents'][0]['parts']
        self.assertEqual(len([p for p in parts if 'inlineData' in p]),4)
        self.assertIn('Best Goals',parts[-1]['text'])

    def test_gemini_errors_are_plain(self):
        cases=[(None,{},503,'GEMINI_API_KEY'),('AIza-x',{'status':400,'text':'API key not valid. Please pass a valid API key.'},503,'refused the API key'),
               ('AIza-x',{'status':404,'text':'models/x is not found'},503,'GEMINI_MODEL'),('AIza-x',{'status':429,'text':'quota'},502,'rate limiting'),
               ('AIza-x',{'finish':'SAFETY'},502,'declined'),('AIza-x',{'text':'not json'},502,'could not be read'),
               ('AIza-x',{'error':ai_helper.urllib.error.URLError('down')},502,'Could not reach')]
        for key,kw,code,words in cases:
            with use_provider('gemini',key=key or ''), unittest.mock.patch.object(ai_helper,'gemini_post',gemini_reply(**kw)):
                r=self.client.post('/quiz/studio/ai/suggest',json=self.body())
            self.assertEqual(r.status_code,code,(kw,r.get_json())); self.assertIn(words,r.get_json()['error'])

    def test_sends_frames_and_schema_and_returns_reviewed_suggestions(self):
        seen={}
        reply=json.dumps({'facts':[{'kind':'year','value':'1998','confidence':'medium','evidence':'scoreboard'}],'intro':'Watch the first touch.','reveal':'x','prompts':[],'picks':[{'kind':'scorer','labels':['Ruud Gullit'],'reason':'r'}],'notes':''})
        with use_provider('claude'), unittest.mock.patch.object(ai_helper,'client',fake_client(reply,seen=seen)):
            r=self.client.post('/quiz/studio/ai/suggest',json=self.body())
        self.assertEqual(r.status_code,200,r.get_json())
        d=r.get_json()
        self.assertEqual((d['model'],len(d['frames']),d['facts'][0]['value'],d['picks'][0]['labels']),('claude-opus-5-5',4,'1998',['Ruud Gullit']))
        self.assertEqual((seen['model'],seen['fallbacks'],seen['thinking']),('claude-opus-5-5','default',{'type':'adaptive'}))
        self.assertEqual(seen['output_config']['format']['type'],'json_schema')
        images=[c for c in seen['messages'][0]['content'] if c['type']=='image']
        self.assertEqual(len(images),4)
        self.assertIn('Best Goals',seen['messages'][0]['content'][-1]['text'])

    def test_missing_credentials_and_refusals_are_plain(self):
        def no_creds(): raise ai_helper.Unavailable(ai_helper.SIGN_IN)
        with use_provider('claude'), unittest.mock.patch.object(ai_helper,'client',no_creds):
            r=self.client.post('/quiz/studio/ai/suggest',json=self.body())
        self.assertEqual((r.status_code,r.get_json()['retry']),(503,False))
        self.assertIn('ant auth login',r.get_json()['error'])
        with use_provider('claude'), unittest.mock.patch.object(ai_helper,'client',fake_client(stop='refusal')):
            r=self.client.post('/quiz/studio/ai/suggest',json=self.body())
        self.assertEqual((r.status_code,r.get_json()['retry']),(502,True))

    def test_status(self):
        with use_provider('claude'):
            self.assertEqual(self.client.get('/quiz/studio/ai').get_json(),{'available':True,'model':'claude-opus-5-5','provider':'claude','label':'Claude'})
        with use_provider('gemini',key='AIza-test'):
            self.assertEqual(self.client.get('/quiz/studio/ai').get_json(),{'available':True,'model':ai_helper.GEMINI_MODEL,'provider':'gemini','label':'Gemini'})

if __name__=='__main__': unittest.main()

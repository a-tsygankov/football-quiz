"""Approves "Sign in with a code" from the online Clip Studio.

    python clip-studio/approve_login.py ABCD-EFGH

The phone shows the code; this computer holds the studio token and vouches for that phone, so the
token is never typed, shown or sent there. Only approve a code that you see on your own screen:
it signs that browser in to your studio for 30 days.
"""
import argparse, json, os, sys
from pathlib import Path
import publish as cloud

def packs_dir(): return Path(os.environ.get('QUIZ_PACKS_DIR') or Path(__file__).resolve().parent.parent/'quiz-packs')

def main(argv=None):
    parser=argparse.ArgumentParser(description='Sign a phone in to the online Clip Studio with the code it shows.')
    parser.add_argument('code',help='the code on the phone, such as ABCD-EFGH')
    code=parser.parse_args(argv).code
    try: cloud.request(cloud.config(packs_dir()),'POST','/api/studio/session/approve',json.dumps({'code':code}).encode('utf-8'),'application/json')
    except (cloud.NotConfigured,cloud.Failed) as e: print(e,file=sys.stderr); return 1
    print('Approved. The phone signs in by itself within a few seconds.')
    return 0

if __name__=='__main__': sys.exit(main())

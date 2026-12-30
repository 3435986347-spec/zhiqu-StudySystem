import json
import pathlib
import sqlite3
import subprocess
import sys
import tempfile
import unittest


class Pair(unittest.TestCase):
    def test_pair(self):
        with tempfile.TemporaryDirectory() as directory:
            db = pathlib.Path(directory) / "fixture.db"
            session = db.with_suffix(".jsonl")
            conn = sqlite3.connect(db)
            conn.execute("create table local_runtime_message_rows(id integer primary key,session_id text,data_json text)")
            for row in ({"role":"user", "msg_content":"private prompt"}, {"role":"assistant", "tool_calls":[{"tool_name":"edit","tool_call_status":3}]}):
                conn.execute("insert into local_runtime_message_rows(session_id,data_json) values (?,?)", ("id",json.dumps(row)))
            conn.commit()
            conn.close()
            def run(prompt):
                session.write_text(json.dumps({"type":"said","text":prompt})+"\n"+json.dumps({"type":"model_failure","phase":"execute"}))
                return subprocess.run([sys.executable, str(pathlib.Path(__file__).with_name('harness_pair.py')), str(db), "id", str(session)], capture_output=True, text=True)
            pair = run("private prompt")
            self.assertEqual(pair.returncode, 0, pair.stderr)
            self.assertNotIn('private', pair.stdout)
            result = json.loads(pair.stdout)
            self.assertIsNone(result["minimax"]["tool_failures"])
            self.assertEqual(result["minimax"]["tool_status_3"], 1)
            self.assertIsNone(result["minimax"]["model_failures"])
            self.assertEqual(result["zhiqu"]["model_failures"], 1)
            self.assertIsNone(result["difference"]["prompt_tokens"])
            self.assertEqual(run("private  prompt").returncode, 2)
            with sqlite3.connect(db) as con:
                usage = dict(input_tokens=9, output_tokens=3, cache_read=21, total_tokens=33)
                con.execute("update local_runtime_message_rows set data_json=? where id=2",
                            (json.dumps(dict(role="assistant", usage=usage)),))
            with session.open("w") as stream:
                for row in (dict(type="said", text="private prompt"), dict(type="usage", prompt=30, cached=21, completion=3)):
                    print(json.dumps(row), file=stream)
            report = json.loads(subprocess.check_output(pair.args))
            self.assertEqual(report["difference"]["prompt_tokens"], 0)
            self.assertEqual(report["minimax"]["cached_tokens"], 21)
            self.assertEqual(report["zhiqu"]["uncached_tokens"], 9)

    def test_blind(self):
        import harness_pair as hp
        self.assertTrue(hasattr(hp, 'blind_pair'))
        a = dict(task='rover', prompt='private', model='a', effort='max', budget=6, device='x',
                 browser='chromium', workspace='empty', references='off', seed=1, views=[[1280,800],[390,844],[960,640]],
                 actions=['replay'], digest='a'*64, cost=0.1, cached_tokens=120, elapsed_ms=1234)
        b = dict(a, digest='b'*64)
        blind, key = hp.blind_pair(a, b)
        self.assertNotIn('private', json.dumps(blind))
        self.assertNotIn('cost', json.dumps(blind))
        self.assertEqual(len(key), 2)
        try:
            samples, _ = hp.blind_pair(dict(a, task='vase'), dict(b, task='vase'))
        except ValueError:
            samples = []
        self.assertEqual([row['task'] for row in samples], ['vase', 'vase'])
        for field in ['prompt','budget','device','references','browser','views','actions','seed']:
            with self.assertRaises(ValueError):
                hp.blind_pair(a, dict(b, **{field:'mismatch'}))

    def test_reveal(self):
        import harness_pair as hp
        self.assertTrue(hasattr(hp, 'reveal'))
        rows = [dict(id='a', digest='a'*64, task='temple'),dict(id='b', digest='b'*64, task='temple')]
        key = {row['id']: dict(digest=row['digest'], arm=i, task='temple') for i,row in enumerate(rows)}
        ratings = [dict(id=row['id'], ratings=dict.fromkeys(('structure','framing','materials','motion','usability'),1)) for row in rows]
        ratings[0]['ratings']['materials']='abstain'
        for row in rows:
            row.update(browser='Chromium', views=[dict(width=w, height=h) for w,h in [(1280,800),(390,844),(960,640)]])
        result = hp.reveal(key, rows, ratings)
        self.assertIsNone(result['delta']['materials'])
        self.assertEqual(result['delta']['structure'], 0)
        rows[0]['digest']='b'*64
        with self.assertRaises(ValueError):
            hp.reveal(key, rows, ratings)
        rows[0]['digest']='a'*64
        rows[1]['browser']='other'
        with self.assertRaises(ValueError):
            hp.reveal(key, rows, ratings)
        rows[1]['browser']='Chromium'
        rows[1]['views'][0]['width']=800
        with self.assertRaises(ValueError):
            hp.reveal(key, rows, ratings)
        rows[1]['views']=[]
        self.assertIsNone(hp.reveal(key, rows, ratings)['delta']['structure'])

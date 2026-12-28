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

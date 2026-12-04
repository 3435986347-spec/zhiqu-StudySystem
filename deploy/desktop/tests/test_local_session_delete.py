"""Run the actual macOS native deletion adapter with an isolated stdin/EOF helper."""
import json
import os
from pathlib import Path
import platform
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[3]
SOURCE = ROOT / 'deploy/desktop/macos-shell/LocalAgent.swift'
MAIN = r'''
import Foundation
let root = CommandLine.arguments[1], node = CommandLine.arguments[2], mode = CommandLine.arguments[3]
let host = URL(fileURLWithPath: root).appendingPathComponent("host/code-host.js")
let agent = LocalAgent(config: LocalAgent.Config(node: URL(fileURLWithPath: node), host: host,
    server: URL(string: "https://example.invalid")!, home: root + "/home", network: "off"))
var reply: [String: Any] = [:], done = false
let id = mode == "invalid" ? "../outside" : mode == "locked" ? "locked" : "app-delete-me"
agent.deleteSession(root: root, id: id) { result, error in
    reply["result"] = result ?? [:]
    reply["error"] = error ?? ""
    done = true
}
if mode == "success" {
    agent.deleteSession(root: root, id: "other") { _, error in reply["busyError"] = error ?? "" }
    let request = LocalRunRequest(folder: root, message: "must not run", history: [], modelId: nil, effort: nil,
        level: "READ", command: nil, token: "zqp_fixtureOnly0123456789", userDecision: false)
    reply["startError"] = agent.start(request, root: root) { _ in } ?? ""
}
let deadline = Date(timeIntervalSinceNow: 10)
while !done && Date() < deadline { RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.01)) }
reply["done"] = done
print(String(data: try! JSONSerialization.data(withJSONObject: reply, options: [.sortedKeys]), encoding: .utf8)!)
'''
HELPER = r'''
const fs = require('node:fs'); const path = require('node:path');
let input = ''; process.stdin.setEncoding('utf8'); process.stdin.on('data', c => input += c);
process.stdin.on('end', () => {
  const req = JSON.parse(input);
  if (req.action !== 'deleteSession') { console.log(JSON.stringify({error:'wrong action'})); process.exitCode=1; return; }
  if (req.id === 'locked') { console.log(JSON.stringify({error:'这段对话正在运行，请稍后重试'})); process.exitCode=1; return; }
  fs.writeFileSync(path.join(req.root,'capture.json'),JSON.stringify({request:req,env:process.env}));
  fs.unlinkSync(path.join(req.root,'.zhiqu/sessions',req.id+'.jsonl'));
  console.log(JSON.stringify({deleted:req.id}));
});
'''


@unittest.skipUnless(platform.system() == 'Darwin', 'macOS native adapter requires Swift/AppKit')
class LocalSessionDelete(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.build = tempfile.TemporaryDirectory(prefix='zhiqu-native-delete-build-')
        directory = Path(cls.build.name)
        (directory/'main.swift').write_text(MAIN)
        cls.binary = directory/'native-delete-check'
        cls.node = shutil.which('node')
        if not cls.node:
            raise RuntimeError('node is required for native deletion checks')
        source = Path(os.environ.get('ZHIQU_DELETE_SWIFT_SOURCE', str(SOURCE)))
        result = subprocess.run(['/usr/bin/swiftc','-O','-framework','AppKit','-o',str(cls.binary),str(directory/'main.swift'),str(source)],text=True,capture_output=True,timeout=120)
        if result.returncode:
            raise RuntimeError(result.stdout+result.stderr)

    @classmethod
    def tearDownClass(cls):
        cls.build.cleanup()

    def setUp(self):
        self.work = tempfile.TemporaryDirectory(prefix='zhiqu-native-delete-data-')
        self.addCleanup(self.work.cleanup)
        self.root = Path(self.work.name)
        for part in ['host','.zhiqu/sessions','home']:
            (self.root/part).mkdir(parents=True)
        (self.root/'host/code-host.js').write_text("throw new Error('the agent must never start');")
        (self.root/'host/session-history.js').write_text(HELPER)
        (self.root/'.zhiqu/sessions/app-delete-me.jsonl').write_text('{"kept":"until deleted"}\n')
        (self.root/'.zhiqu/sessions/other.jsonl').write_text('{"untouched":true}\n')
        (self.root/'project.txt').write_text('project stays\n')

    def run_native(self, mode):
        result = subprocess.run([str(self.binary),str(self.root),self.node,mode],env={**os.environ,'ZHIQU_TOKEN':'must-not-inherit','NODE_OPTIONS':'--require=/missing/preload.js'},text=True,capture_output=True,timeout=15)
        self.assertEqual(result.returncode,0,result.stdout+result.stderr)
        reply = json.loads(result.stdout)
        self.assertTrue(reply['done'],reply)
        return reply

    def test_delete_uses_stdin_eof_and_serializes_start_without_inheriting_secrets(self):
        reply = self.run_native('success')
        self.assertEqual(reply['result'],{'deleted':'app-delete-me'})
        self.assertEqual(reply['error'],'')
        self.assertIn('删除',reply['busyError'])
        self.assertIn('删除',reply['startError'])
        self.assertFalse((self.root/'.zhiqu/sessions/app-delete-me.jsonl').exists())
        self.assertTrue((self.root/'.zhiqu/sessions/other.jsonl').exists())
        self.assertEqual((self.root/'project.txt').read_text(),'project stays\n')
        capture = json.loads((self.root/'capture.json').read_text())
        self.assertEqual(capture['request'],{'action':'deleteSession','root':str(self.root),'id':'app-delete-me'})
        self.assertNotIn('NODE_OPTIONS',capture['env'])
        self.assertNotIn('ZHIQU_TOKEN',capture['env'])

    def test_helper_refusal_is_returned_without_reporting_success(self):
        reply = self.run_native('locked')
        self.assertEqual(reply['result'],{})
        self.assertIn('正在运行',reply['error'])
        self.assertTrue((self.root/'.zhiqu/sessions/app-delete-me.jsonl').exists())

    def test_invalid_id_never_starts_the_helper(self):
        reply = self.run_native('invalid')
        self.assertEqual(reply['result'],{})
        self.assertIn('编号',reply['error'])
        self.assertFalse((self.root/'capture.json').exists())

    def test_missing_component_asks_for_desktop_update(self):
        (self.root/'host/session-history.js').unlink()
        reply = self.run_native('missing')
        self.assertEqual(reply['result'],{})
        self.assertIn('更新桌面应用',reply['error'])

    def test_success_warning_is_not_lost_in_the_native_adapter(self):
        (self.root/'host/session-history.js').write_text(HELPER.replace('{deleted:req.id}', '{deleted:req.id,warning:"附属文件清理未完成"}'))
        reply = self.run_native('warning')
        self.assertEqual(reply['result'],{'deleted':'app-delete-me','warning':'附属文件清理未完成'})

    def test_actual_shared_helper_deletes_record_and_index_only(self):
        helper = self.root/'host/session-history.js'
        helper.unlink()
        helper.symlink_to(ROOT/'zhiqu-cli/src/host/session-history.js')
        index = {'sessions':[{'id':'app-delete-me','title':'delete this'},{'id':'other','title':'retain this'}],'lastSessionId':'app-delete-me','otherSetting':'retained'}
        (self.root/'.zhiqu/setup.json').write_text(json.dumps(index))
        reply = self.run_native('actual')
        self.assertEqual(reply['result'],{'deleted':'app-delete-me'})
        self.assertEqual(reply['error'],'')
        self.assertFalse((self.root/'.zhiqu/sessions/app-delete-me.jsonl').exists())
        self.assertTrue((self.root/'.zhiqu/sessions/other.jsonl').exists())
        self.assertEqual((self.root/'project.txt').read_text(),'project stays\n')
        updated = json.loads((self.root/'.zhiqu/setup.json').read_text())
        self.assertEqual(updated['sessions'],[{'id':'other','title':'retain this'}])
        self.assertEqual(updated['otherSetting'],'retained')
        self.assertFalse(list((self.root/'.zhiqu').rglob('*.lock')))


if __name__ == '__main__':
    unittest.main()

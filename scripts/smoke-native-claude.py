"""Real Claude CLI against an isolated loopback Messages fixture; no real account."""
import json
import os
from pathlib import Path
import selectors
import subprocess
import tempfile
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


class Provider(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        data = json.loads(self.rfile.read(int(self.headers['content-length'])))
        if self.path.split('?')[0] != '/v1/messages':
            self.send_error(404)
            return
        messages = data['messages']
        text = json.dumps(messages)
        if 'check-resume' in text:
            self.server.resumed = 'test-permission' in text and 'fixture-finished' in text
        tool = 'test-permission' in text and 'tool_result' not in text and 'check-resume' not in text
        usage = {'input_tokens': 50, 'output_tokens': 8}
        mid = 'msg_' + uuid.uuid4().hex
        msg = {'type': 'message', 'role': 'assistant', 'content': [], 'id': mid,
               'stop_reason': None, 'stop_sequence': None, 'model': data['model'], 'usage': usage}
        block = {'type': 'text', 'text': ''}
        delta = {'type': 'text_delta', 'text': 'fixture-finished'}
        if tool:
            block = {'type': 'tool_use', 'name': 'Write', 'id': 'toolu_1', 'input': {}}
            args = {'file_path': str(self.server.target), 'content': 'fixture'}
            delta = {'type': 'input_json_delta', 'partial_json': json.dumps(args)}
        reason = 'tool_use' if tool else 'end_turn'
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream')
        self.end_headers()
        for name, payload in [
            ('message_start', {'message': msg}),
            ('content_block_start', {'index': 0, 'content_block': block}),
            ('content_block_delta', {'index': 0, 'delta': delta}),
            ('content_block_stop', {'index': 0}),
            ('message_delta', {'delta': {'stop_reason': reason, 'stop_sequence': None}, 'usage': usage}),
            ('message_stop', {}),
        ]:
            frame = json.dumps({'type': name, **payload})
            self.wfile.write(f'event: {name}\ndata: {frame}\n\n'.encode())


def run(root, server, sid, allow, resume=None, fork=False, at=None):
    config = root / 'agent'
    config.mkdir(exist_ok=True)
    mcp = root / 'companion.json'
    mcp.write_text('{"mcpServers":{}}')
    settings = {'permissions': {'ask': ['Read', 'Edit', 'Write', 'Bash', 'Grep', 'Glob', 'mcp__maxcode-mcp__*']}}
    args = ['claude', '--print', '--verbose', '--include-partial-messages', '--replay-user-messages', '--input-format', 'stream-json',
            '--output-format', 'stream-json', '--permission-mode', 'default', '--tools', 'Read,Edit,Write,Bash,Grep,Glob',
            '--strict-mcp-config', '--setting-sources', 'user', '--disable-slash-commands', '--mcp-config', str(mcp),
            '--permission-prompt-tool', 'stdio', '--settings', json.dumps(settings)]
    if resume:
        args += ['--resume', resume]
    if fork:
        args += ['--fork-session']
    if not resume or fork:
        args += ['--session-id', sid]
    if at:
        args += ['--resume-session-at', at]
    env = {'HOME': str(root), 'PATH': os.environ['PATH'], 'CLAUDE_CONFIG_DIR': str(config),
           'ANTHROPIC_API_KEY': 'fixture-not-a-key', 'ANTHROPIC_BASE_URL': f'http://127.0.0.1:{server.server_port}',
           'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC': '1', 'DISABLE_AUTOUPDATER': '1', 'CI': '1'}
    p = subprocess.Popen(args, cwd=root, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, bufsize=0)
    def send(message):
        p.stdin.write((json.dumps(message)+'\n').encode())
    asked = streamed = initialized = False
    steer_id = str(uuid.uuid4())
    echoed = False
    try:
        with selectors.DefaultSelector() as selector:
            selector.register(p.stdout, selectors.EVENT_READ)
            end = time.monotonic()+45
            send({'type':'control_request','request_id':'init','request':{'subtype':'initialize'}})
            while True:
                assert time.monotonic() < end and selector.select(end-time.monotonic()), 'Claude timed out'
                line = p.stdout.readline()
                assert line, 'Claude exited unexpectedly'
                event = json.loads(line)
                kind = event['type']
                if kind == 'control_response' and event['response']['request_id'] == 'init':
                    assert event['response']['subtype'] == 'success'
                    assert event.get('session_id', sid) == sid
                    initialized = True
                    mcp.unlink()
                    send({'type':'user','session_id':sid,'parent_tool_use_id':None,'message':{
                        'role':'user','content':'check-resume' if resume else 'test-permission'}})
                elif kind == 'control_request':
                    req = event['request']
                    assert req['subtype'] == 'can_use_tool' and req['tool_name'] == 'Write'
                    assert not resume and not asked and not server.target.exists()
                    assert req['input']['file_path'] == str(server.target)
                    asked = True
                    if allow is None:
                        send({'type':'control_request','request_id':'cancel','request':{'subtype':'interrupt'}})
                        end = time.monotonic()+12
                        continue
                    send({'type':'user','session_id':sid,'uuid':steer_id,'origin':{'kind':'human'},'priority':'next',
                          'parent_tool_use_id':None,'message':{'role':'user','content':'steering-fixture'}})
                    answer = {'behavior':'allow','updatedInput':req['input']} if allow else {'behavior':'deny','message':'Not approved'}
                    send({'type':'control_response','response':{'subtype':'success','request_id':event['request_id'],'response':answer}})
                elif kind == 'user' and event.get('uuid') == steer_id:
                    echoed = True
                elif kind == 'stream_event':
                    streamed |= event['event'].get('delta',{}).get('text') == 'fixture-finished'
                elif kind == 'result':
                    if allow is None:
                        assert asked and initialized and event['session_id'] == sid
                        break
                    assert initialized and event.get('subtype') == 'success', (event.get('subtype'), event.get('result','')[:200])
                    assert event['session_id'] == sid and streamed
                    assert resume or echoed, 'Claude did not acknowledge steering before turn completion'
                    break
    finally:
        p.stdin.close()
        try:
            p.wait(timeout=12)
        except subprocess.TimeoutExpired:
            p.kill()
            p.wait()
    if resume:
        assert server.resumed, 'Claude did not receive original messages'
    else:
        assert asked and server.target.exists() == bool(allow)
        if allow:
            assert server.target.read_text().strip() == 'fixture'


if __name__ == '__main__':
    with ThreadingHTTPServer(('127.0.0.1', 0), Provider) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            for allow in [None, False, True]:
                with tempfile.TemporaryDirectory() as tmp:
                    root = Path(tmp)
                    server.target = root / 'approved.txt'
                    sid = str(uuid.uuid4())
                    run(root,server,sid,allow)
                    if allow is None:
                        print('Claude cancel during approval OK')
                        continue
                    transcript = next((root / 'agent/projects').rglob(sid + '.jsonl'))
                    records = [json.loads(line) for line in transcript.read_text().splitlines()]
                    at = next(v['uuid'] for v in reversed(records) if v['type'] == 'assistant')
                    server.resumed = False
                    run(root,server,sid,allow,resume=sid)
                    parent = transcript.read_bytes()
                    server.resumed = False
                    run(root,server,str(uuid.uuid4()),allow,resume=sid,fork=True,at=at)
                    assert parent == transcript.read_bytes()
                    print('Claude', 'approved' if allow else 'declined', '+ resume + point fork OK')
        finally:
            server.shutdown()

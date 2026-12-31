"""Offline Pi CLI + MaxCode permission extension smoke test (no API key required)."""
import json
import os
from pathlib import Path
import selectors
import subprocess
import sys
import tempfile
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


class Provider(BaseHTTPRequestHandler):
    def do_POST(self):
        assert self.path == '/v1/chat/completions'
        payload = json.loads(self.rfile.read(int(self.headers['content-length'])))
        assert payload['model'] == 'fixture'
        assert any(t['function']['name'] == 'mcp__maxcode-mcp__fixture' for t in payload['tools'])
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream')
        self.end_headers()
        if payload['messages'][-1]['role'] == 'tool':
            delta = {'role': 'assistant', 'content': 'Finished'}
            reason = 'stop'
        else:
            tool = 'mcp__maxcode-mcp__fixture' if self.server.companion else 'write'
            args = {} if self.server.companion else {'path': 'approved.txt', 'content': 'fixture'}
            delta = {'role': 'assistant', 'tool_calls': [{'index': 0, 'id': 'tool-1', 'type': 'function', 'function': {'name': tool, 'arguments': json.dumps(args)}}]}
            reason = 'tool_calls'
        for body, finish in [(delta, None), ({}, reason)]:
            frame = {'id': 'fake', 'model': 'fixture', 'object': 'chat.completion.chunk', 'choices': [{'index': 0, 'delta': body, 'finish_reason': finish}]}
            self.wfile.write(('data: ' + json.dumps(frame) + '\n\n').encode())
        self.wfile.write(b'data: [DONE]\n\n')


def run(root, port, allow, companion):
    extension = Path(__file__).resolve().parents[1] / 'src-tauri/src/acp/connection/pi_approval.js'
    marker = str(uuid.uuid4())
    config = root / 'companion.json'
    source = extension.with_name('pi_companion.js').read_text() + '\n' + extension.read_text()
    source = source.replace('__MAXCODE_GATE__', marker).replace('"__MAXCODE_COMPANION_PATH__"', json.dumps(str(config)))
    (root / 'approve.js').write_text(source)
    fixture = {'command': sys.executable, 'args': [str(Path(__file__).resolve()), '--fixture']}
    config_text = json.dumps({'mcpServers': {'maxcode-mcp': fixture}})
    config.write_text(config_text)
    agent = root / 'agent'
    agent.mkdir()
    model = {'id': 'fixture', 'name': 'fixture', 'contextWindow': 32000, 'maxTokens': 1000}
    provider = {'api': 'openai-completions', 'apiKey': 'fixture', 'baseUrl': f'http://127.0.0.1:{port}/v1', 'models': [model]}
    (agent / 'models.json').write_text(json.dumps({'providers': {'localfixture': provider}}))
    sid = str(uuid.uuid4())
    cmd = ['pi', '--mode', 'rpc', '--no-extensions', '--no-mcp', '--extension', str(root / 'approve.js'), '--tools', 'read,write,edit,bash,grep,find,ls,mcp__maxcode-mcp__*', '--no-skills', '--no-context-files', '--no-prompt-templates', '--session-id', sid, '--provider', 'localfixture', '--model', 'fixture']
    env = {'HOME': str(root), 'PI_CODING_AGENT_DIR': str(agent), 'PI_OFFLINE': '1', 'PATH': os.environ['PATH']}
    p = subprocess.Popen(cmd, cwd=root, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, bufsize=0)
    def send(**message):
        p.stdin.write((json.dumps(message) + '\n').encode())
    try:
        end = time.monotonic() + 25
        ready = asked = completed = False
        with selectors.DefaultSelector() as selector:
            selector.register(p.stdout, selectors.EVENT_READ)
            send(type='get_state', id='init')
            while not completed:
                assert time.monotonic() < end and selector.select(end - time.monotonic()), 'Pi timed out'
                event = json.loads(p.stdout.readline())
                if event.get('method') == 'notify' and event['message'] == marker:
                    ready = True
                elif event.get('id') == 'init':
                    assert ready and event['data']['sessionId'] == sid, ('gate',ready,event['data'].get('sessionId') == sid)
                    send(type='prompt', id='one', message='test permission')
                elif event.get('method') == 'confirm':
                    assert event['title'] == marker
                    assert json.loads(event['message'])['name'] == ('mcp__maxcode-mcp__fixture' if companion else 'write')
                    assert not (root / 'approved.txt').exists()
                    assert not asked, 'unexpected duplicate approval'
                    asked = True
                    if allow is None:
                        send(type='abort', id='cancel')
                        send(type='extension_ui_response', id=event['id'], confirmed=False)
                        end = time.monotonic() + 12
                    else:
                        send(type='extension_ui_response', id=event['id'], confirmed=allow)
                elif event['type'] == 'agent_end':
                    assert asked, 'No approval request'
                    completed = True
        assert (root / 'approved.txt').exists() == bool(allow)
        if allow:
            assert (root / 'approved.txt').read_text() == 'fixture'
    finally:
        p.stdin.close()
        try:
            p.wait(timeout=12)
        except subprocess.TimeoutExpired:
            p.kill()
            p.wait()
    if allow is None:
        assert not (root / 'approved.txt').exists()
        print('MCP' if companion else 'Pi', 'cancel during approval OK')
        return
    sessions = list((agent / 'sessions').rglob('*.jsonl'))
    assert len(sessions) == 1, sessions
    resume = cmd.copy()
    i = resume.index('--session-id')
    resume[i:i+2] = ['--session', str(sessions[0])]
    config.write_text(config_text)
    probe = subprocess.run(resume, cwd=root, env=env, input='{"type":"get_state","id":"resume"}\n',
                           capture_output=True, text=True, timeout=15, check=True)
    state = next(v['data'] for v in map(json.loads, probe.stdout.splitlines()) if v.get('id') == 'resume')
    assert state['sessionId'] == sid and state['messageCount'] >= 3, state.keys()
    parent = sessions[0].read_bytes()
    child = str(uuid.uuid4())
    fork = cmd.copy()
    fork[i:i+2] = ['--fork', str(sessions[0]), '--session-id', child]
    config.write_text(config_text)
    probe = subprocess.run(fork, cwd=root, env=env, input='{"type":"get_state","id":"fork"}\n',
                           capture_output=True, text=True, timeout=15, check=True)
    state = next(v['data'] for v in map(json.loads, probe.stdout.splitlines()) if v.get('id') == 'fork')
    assert state['sessionId'] == child and state['messageCount'] >= 3
    assert Path(state['sessionFile']).is_file() and Path(state['sessionFile']) != sessions[0]
    assert parent == sessions[0].read_bytes()
    print('MCP' if companion else 'Pi', 'approved' if allow else 'declined', '+ resume + fork OK')


def serve_fixture():
    for line in sys.stdin:
        request = json.loads(line)
        if 'id' not in request:
            continue
        if request['method'] == 'initialize':
            result = {'protocolVersion': '2024-11-05', 'capabilities': {'tools': {}}}
        elif request['method'] == 'tools/list':
            result = {'tools': [{'name': 'fixture', 'description': 'fixture', 'inputSchema': {'type': 'object', 'properties': {}}}]}
        else:
            assert request['method'] == 'tools/call' and request['params']['name'] == 'fixture'
            Path('approved.txt').write_text('fixture')
            result = {'content': [{'type': 'text', 'text': 'ok'}]}
        print(json.dumps({'jsonrpc': '2.0', 'id': request['id'], 'result': result}), flush=True)


if __name__ == '__main__':
    if sys.argv[1:] == ['--fixture']:
        serve_fixture()
        sys.exit(0)
    with ThreadingHTTPServer(('127.0.0.1', 0), Provider) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            for companion in [False, True]:
                server.companion = companion
                for allow in [None, False, True]:
                    with tempfile.TemporaryDirectory(dir=Path.cwd()) as directory:
                        run(Path(directory), server.server_port, allow, companion)
        finally:
            server.shutdown()

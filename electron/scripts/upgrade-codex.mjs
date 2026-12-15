// Optional end-to-end check using an installed Codex CLI. Only the model
// endpoint is simulated. The CLI owns the native SQLite index and rollouts.
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { once } from "node:events"
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { setTimeout as wait } from "node:timers/promises"
import { promisify } from "node:util"

const priorQuestion = "Codex prior question"
const priorAnswer = "Codex prior answer"
const followUp = "Continue old project"
const nextAnswer = "Continued same conversation"
const suggestion = "Run the project tests"

// A minimal Responses stream is enough for both 'codex exec' and the app
// server. No tool calls, account credentials or remote model are needed.
function reply(turn) {
  const text = [priorAnswer, nextAnswer, JSON.stringify({ suggestion })][
    turn - 1
  ]
  const item = {
    type: "message",
    role: "assistant",
    id: "msg_" + turn,
    status: "completed",
    content: [{ type: "output_text", text, annotations: [] }],
  }
  const response = {
    object: "response",
    id: "resp_" + turn,
    status: "in_progress",
    output: [],
  }
  const frames = [
    { type: "response.created", response },
    {
      type: "response.output_item.added",
      output_index: 0,
      item: { ...item, status: "in_progress", content: [] },
    },
    {
      type: "response.output_text.delta",
      item_id: item.id,
      output_index: 0,
      content_index: 0,
      delta: text,
    },
    { type: "response.output_item.done", output_index: 0, item },
    {
      type: "response.completed",
      response: {
        ...response,
        status: "completed",
        output: [item],
        usage: { input_tokens: 20, output_tokens: 5, total_tokens: 25 },
      },
    },
  ]
  return frames
    .map(
      (frame) =>
        "event: " + frame.type + "\ndata: " + JSON.stringify(frame) + "\n\n"
    )
    .join("")
}

export async function startRealCodexFixture(project) {
  const requests = []
  const server = createServer((req, res) => {
    if (req.method !== "POST" || req.url !== "/v1/responses") {
      res.writeHead(404).end()
      return
    }
    let body = ""
    req.setEncoding("utf8")
    req.on("data", (part) => {
      body += part
    })
    req.on("end", () => {
      requests.push(body)
      res.writeHead(200, { "Content-Type": "text/event-stream" })
      res.end(reply(requests.length))
    })
  })
  const close = () => {
    server.close()
    server.closeAllConnections()
  }
  try {
    server.listen(0, "127.0.0.1")
    await once(server, "listening")
    const home = process.env.CODEX_HOME
    mkdirSync(home, { recursive: true })
    const file = join(home, "config.toml")
    const config = [
      'model_provider = "codeg"',
      'model = "gpt-5.4"',
      'approval_policy = "never"',
      'sandbox_mode = "read-only"',
      "check_for_update_on_startup = false",
      "[model_providers.codeg]",
      'name = "Local migration fixture"',
      'base_url = "http://127.0.0.1:' + server.address().port + '/v1"',
      'wire_api = "responses"',
      "request_max_retries = 0",
      "stream_max_retries = 0",
      "[features]",
      "apps = false",
      "[analytics]",
      "enabled = false",
      "",
    ].join("\n")
    writeFileSync(file, config, { flag: "wx", mode: 0o600 })
    const seed = promisify(execFile)(
      process.env.CODEX_PATH,
      [
        "exec",
        "--skip-git-repo-check",
        "--sandbox",
        "read-only",
        "--json",
        priorQuestion,
      ],
      { cwd: project, timeout: 45000 }
    )
    // codex exec also reads a piped prompt. Signal EOF even with a text argument.
    seed.child.stdin.end()
    const { stdout } = await seed
    const event = stdout
      .trim()
      .split("\n")
      .map((s) => JSON.parse(s))
      .find((e) => e.type === "thread.started")
    const id = event?.thread_id
    assert.ok(id, "Codex did not create a test thread")
    const dbName = readdirSync(home).find((name) =>
      /^state_\d+\.sqlite$/.test(name)
    )
    assert.ok(dbName, "Codex did not create a native thread index")
    const readThread = () => {
      const db = new DatabaseSync(join(home, dbName), { readOnly: true })
      try {
        const rows = db
          .prepare("SELECT id, model_provider, rollout_path FROM threads")
          .all()
        assert.equal(rows.length, 1, "Unexpected new Codex thread")
        assert.equal(rows[0].id, id)
        assert.equal(rows[0].model_provider, "codeg")
        return rows[0].rollout_path
      } finally {
        db.close()
      }
    }
    const path = readThread()
    const history = readFileSync(path)
    assert.ok(history.includes(priorQuestion) && history.includes(priorAnswer))
    let continued = false
    return {
      id,
      path,
      history,
      prediction: {
        clientId: "smoke",
        baseUrl: "http://127.0.0.1:" + server.address().port + "/v1",
        model: "reply-only",
        prompt: "Suggest a reply.",
      },
      close,
      check() {
        assert.equal(readFileSync(file, "utf8"), config)
        assert.equal(readThread(), path)
        const bytes = readFileSync(path)
        // Upgrading must leave the rollout unchanged. A deliberate follow-up
        // can append bytes but may never rewrite the previous messages.
        assert.deepEqual(
          continued ? bytes.subarray(0, history.length) : bytes,
          history
        )
        if (continued) {
          assert.ok(bytes.includes(nextAnswer))
          assert.ok(
            !bytes.includes(suggestion),
            "Suggestion leaked into the rollout"
          )
        }
      },
      async continueThread(send, snapshot) {
        await send(followUp)
        for (let i = 0; i < 250; i++) {
          if (readFileSync(path).includes(nextAnswer)) {
            continued = true
            break
          }
          await wait(100)
        }
        assert.ok(continued, "Second reply did not reach the original rollout")
        for (let i = 0; i < 150; i++) {
          if ((await snapshot())?.prompt_suggestion === suggestion) break
          await wait(50)
        }
        assert.equal((await snapshot()).prompt_suggestion, suggestion)
        assert.equal(requests.length, 3)
        const prediction = JSON.parse(requests[2])
        assert.equal(prediction.model, "reply-only")
        assert.equal(prediction.reasoning.effort, "low")
        assert.equal(prediction.tools, undefined)
        assert.equal(prediction.previous_response_id, undefined)
        assert.deepEqual(prediction.input, [
          { role: "user", content: priorQuestion },
          { role: "assistant", content: priorAnswer },
          { role: "user", content: followUp },
          { role: "assistant", content: nextAnswer },
        ])
        for (const message of [priorQuestion, priorAnswer, followUp]) {
          assert.ok(
            requests[1].includes(message),
            "Resumed model request lost prior context"
          )
        }
      },
      checkReopened(historyText) {
        assert.ok(
          historyText.includes(followUp) && historyText.includes(nextAnswer)
        )
        assert.ok(!historyText.includes(suggestion))
        console.log(
          "[upgrade smoke] PASS resumed a real Codex thread, received a draft suggestion and reopened only the two actual turns"
        )
      },
    }
  } catch (error) {
    close()
    throw error
  }
}

# frozen_string_literal: true

require("minitest/autorun")
require("e621stream")

class FakeConnection
  attr_reader(:sent)

  Message = Struct.new(:buffer)

  def initialize(script)
    @script = script
    @sent = []
  end

  def read
    step = @script.shift
    case step
    when nil then nil
    when Exception then raise(step)
    else Message.new(JSON.generate(step))
    end
  end

  def write(message)
    @sent << JSON.parse(message.buffer)
  end

  def flush; end

  def close(*); end
end

class FakeConnector < E621Stream::Client::Connector
  attr_reader(:connections, :urls)
  attr_accessor(:url_errors)

  def initialize(*scripts)
    super()
    @scripts = scripts
    @connections = []
    @urls = []
    @url_errors = []
  end

  def websocket_url(url)
    error = @url_errors.shift
    raise(error) if error

    url.start_with?("ws") ? url : "wss://somewhere.test/ws"
  end

  def connect(url)
    @urls << url
    connection = FakeConnection.new(@scripts.shift || [Protocol::WebSocket::ClosedError.new("done", E621Stream::CloseCodes::AUTHENTICATION_FAILED)])
    @connections << connection
    yield(connection)
  end
end

class ClientTest < Minitest::Test
  HELLO = { op: "hello", d: { version: 2 } }.freeze

  def dispatch(id, type = "post.create", extra = {})
    { op: "dispatch", s: id, t: "2026-11-09T00:00:00Z", d: { type: type, recovered: false, private: false, data: { id: 1 }, **extra } }
  end

  def notice(name, id, data)
    { op: name, s: id, t: "2026-11-09T00:00:00Z", d: { notice: true, type: name, data: data } }
  end

  def fatal(code = E621Stream::CloseCodes::AUTHENTICATION_FAILED, message = "invalid credentials")
    [{ op: "error", d: { code: code, message: message } }, Protocol::WebSocket::ClosedError.new(message, code)]
  end

  def client(connector, **options)
    E621Stream::Client.new(username: "someone", api_key: "key", subscriptions: ["post.create"], connector: connector, **options)
  end

  def test_identifies_with_its_credentials_and_subscriptions
    connector = FakeConnector.new([HELLO, *fatal])
    client(connector, client: "tests").run
    library = { "name" => "rubygems:e621stream", "version" => E621Stream::VERSION }
    assert_equal({ "op" => "identify", "d" => { "subscriptions" => ["post.create"], "auth" => { "username" => "someone", "api_key" => "key" }, "client" => "tests", "library" => library } },
                 connector.connections[0].sent[0])
  end

  def test_advisories_are_passed_on_once_each_across_reconnects
    advisory = { id: "a", level: "info", audience: "everyone", message: "hi", url: nil, sunset: nil }
    connector = FakeConnector.new([HELLO, { op: "advisory", d: advisory }, IOError.new("connection reset")],
                                  [HELLO, { op: "advisory", d: advisory }, { op: "advisory", d: { **advisory, id: "b" } }, *fatal])
    advised = []
    stream = client(connector)
    stream.on(:advisory) { |data| advised << data["id"] }
    stream.run
    assert_equal(%w[a b], advised)
  end

  def test_advisories_nobody_listens_for_are_printed
    connector = FakeConnector.new([HELLO, { op: "advisory", d: { id: "a", level: "info", audience: "everyone", message: "hi", url: "https://e621.stream/events", sunset: nil } }, *fatal])
    _, err = capture_io { client(connector).run }
    assert_includes(err, "[e621stream] hi (https://e621.stream/events)")
  end

  def test_connects_to_the_websocket_url_from_info
    connector = FakeConnector.new([HELLO, *fatal])
    client(connector).run
    assert_equal(["wss://somewhere.test/ws?v=2"], connector.urls)
  end

  def test_connects_to_a_websocket_url_directly
    assert_equal("ws://127.0.0.1:3000/ws", E621Stream::Client::Connector.new.websocket_url("ws://127.0.0.1:3000/ws"))
  end

  def test_keeps_other_query_parameters
    connector = FakeConnector.new([HELLO, *fatal])
    client(connector, url: "ws://127.0.0.1:3000/ws?compress=zlib-stream&v=1").run
    assert_equal(["ws://127.0.0.1:3000/ws?compress=zlib-stream&v=2"], connector.urls)
  end

  def test_doesnt_reconnect_on_an_unsupported_version
    connector = FakeConnector.new([*fatal(E621Stream::CloseCodes::UNSUPPORTED_VERSION, "protocol version 2 isn't supported")])
    closes = []
    stream = client(connector)
    stream.on(:close) { |info| closes << info[:reconnecting] }
    stream.run
    assert_equal([false], closes)
    assert_equal(1, connector.connections.size)
  end

  def test_a_hello_for_another_version_closes_without_identifying
    connector = FakeConnector.new([{ op: "hello", d: { version: 3 } }, HELLO])
    errors = []
    closes = []
    stream = client(connector)
    stream.on(:error) { |error| errors << error.message }.on(:close) { |info| closes << info[:reconnecting] }
    stream.run
    assert_equal(["the server speaks protocol version 3, this client is for 2, update it"], errors)
    assert_equal([false], closes)
    assert_empty(connector.connections[0].sent)
  end

  def test_passes_context_on_with_the_event
    connector = FakeConnector.new([HELLO, dispatch("1-0", "pool.add_posts", { context: { post_ids: [5], updater_id: 2 } }), dispatch("2-0", "pool.add_posts"), *fatal])
    contexts = []
    stream = client(connector)
    stream.on("pool.add_posts") { |event| contexts << event.context }
    stream.run
    assert_equal([{ "post_ids" => [5], "updater_id" => 2 }, nil], contexts)
  end

  def test_retries_when_info_fails
    connector = FakeConnector.new([HELLO, *fatal])
    connector.url_errors = [RuntimeError.new("https://e621.stream/info returned 502")]
    errors = []
    stream = client(connector)
    stream.on(:error) { |error| errors << error.message }
    stream.run
    assert_equal(["https://e621.stream/info returned 502", "invalid credentials"], errors)
    assert_equal(1, connector.connections.size)
  end

  def test_sends_events_to_dispatch_and_their_types_listeners
    connector = FakeConnector.new([HELLO, dispatch("1-0"), dispatch("2-0", "comment.create"), *fatal])
    all = []
    posts = []
    stream = client(connector)
    stream.on(:dispatch) { |event| all << event.id }.on("post.create") { |event| posts << event.data["id"] }
    stream.run
    assert_equal(%w[1-0 2-0], all)
    assert_equal([1], posts)
    assert_equal("2-0", stream.cursor)
  end

  def test_private_events_dont_move_the_cursor
    connector = FakeConnector.new([HELLO, dispatch("1-0"), dispatch("dmail.create:5", "dmail.create", private: true), *fatal])
    stream = client(connector)
    private_events = []
    stream.on("dmail.create") { |event| private_events << event.private? }
    stream.run
    assert_equal([true], private_events)
    assert_equal("1-0", stream.cursor)
  end

  def test_reconnects_and_resumes_from_the_last_event
    connector = FakeConnector.new([HELLO, dispatch("7-0"), IOError.new("connection reset")], [HELLO, *fatal])
    reconnecting = []
    stream = client(connector)
    stream.on(:reconnecting) { |info| reconnecting << info[:attempt] }
    stream.run
    assert_equal([1], reconnecting)
    assert_equal(2, connector.connections.size)
    assert_equal("7-0", connector.connections[1].sent[0]["d"]["cursor"])
  end

  def test_doesnt_reconnect_after_a_close_retrying_wont_fix
    connector = FakeConnector.new([HELLO, *fatal])
    errors = []
    closes = []
    stream = client(connector)
    stream.on(:error) { |error| errors << error.code }.on(:close) { |info| closes << info[:reconnecting] }
    stream.run
    assert_equal([E621Stream::CloseCodes::AUTHENTICATION_FAILED], errors)
    assert_equal([false], closes)
    assert_equal(1, connector.connections.size)
  end

  def test_recoveries_are_passed_on
    window = { from: "2026-11-14T02:00:00Z", to: "2026-11-14T08:00:00Z", sources: ["posts"] }
    script = [HELLO, { op: "ready", d: {} }, notice("recovery", "1-0", window.merge(done: false)),
              dispatch("2-0", "post.create", { recovered: true }),
              notice("recovery", "3-0", window.merge(done: true, status: "done", events: 1)), *fatal,]
    stream = client(FakeConnector.new(script))
    recoveries = []
    recovered = []
    stream.on(:recovery) { |recovery| recoveries << recovery["done"] }.on(:dispatch) { |event| recovered << event.recovered? }
    stream.run
    assert_equal([false, true], recoveries)
    assert_equal([true], recovered)
  end

  def test_slow_mode_is_passed_on
    script = [HELLO, { op: "ready", d: {} }, notice("slow_mode", "1-0", { enabled: true, scale: 3, since: "2026-11-18T00:00:00Z" }),
              notice("slow_mode", "2-0", { enabled: false, scale: nil, since: "2026-11-18T01:00:00Z" }), *fatal,]
    stream = client(FakeConnector.new(script))
    scales = []
    stream.on(:slow_mode) { |mode| scales << mode["scale"] }
    stream.run
    assert_equal([3, nil], scales)
    assert_equal("2-0", stream.cursor)
  end

  def test_hidden_posts
    script = [HELLO, { op: "ready", d: {} }, notice("hidden_posts", "1-0", { enabled: true, since: "2026-12-25T00:00:00Z" }),
              dispatch("2-0", "post_version.create", { hidden: true }), dispatch("3-0", "post.create"), *fatal,]
    connector = FakeConnector.new(script)
    stream = client(connector, hidden_posts: true)
    enabled = []
    hidden = []
    stream.on(:hidden_posts) { |change| enabled << change["enabled"] }.on(:dispatch) { |event| hidden << event.hidden? }
    stream.run
    assert_equal(true, connector.connections[0].sent[0]["d"]["hidden_posts"])
    assert_equal([true], enabled)
    assert_equal([true, false], hidden)
  end

  def test_snapshots_get_their_reply
    first = { op: "snapshot", d: { resource: "post", nonce: "1", snapshots: { "1" => { "id" => 1, "rating" => "s" } }, done: false } }
    rest = { op: "snapshot", d: { resource: "post", nonce: "1", snapshots: { "2" => nil }, done: true } }
    connector = FakeConnector.new([HELLO, { op: "ready", d: {} }, first, rest, *fatal])
    stream = client(connector)
    posts = nil
    stream.on(:ready) { stream.snapshots("post", [1, 2]) { |snapshots| posts = snapshots } }
    stream.run
    assert_equal({ "op" => "snapshot", "d" => { "resource" => "post", "ids" => [1, 2], "nonce" => "1" } }, connector.connections[0].sent[1])
    assert_equal({ 1 => { "id" => 1, "rating" => "s" }, 2 => nil }, posts)
  end

  def test_snapshots_need_ready
    assert_raises(RuntimeError) { client(FakeConnector.new).snapshots("post", [1]) { nil } }
  end

  def test_event_types_match_the_server
    assert_includes(E621Stream::Events::EVENT_TYPES, "post.create")
    assert_equal(%w[dmail.create private_post_set.add_posts private_post_set.remove_posts], E621Stream::Events::PRIVATE_EVENT_TYPES)
  end
end

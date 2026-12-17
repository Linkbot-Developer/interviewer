import { beforeEach, describe, expect, it, vi } from "vitest";
import { json } from "./fetch-stub";
import { APP_ID, APP_SECRET, bodyJson, calls, expectNoLeak, failure, find, input, lark, loadLarkCalendar, ok, stubCalendar, TOKEN, USER_LOOKUP_ROUTE } from "./lark-fixture";

beforeEach(loadLarkCalendar);

describe("a recruiter who signed in with Lark", () => {
  it("is added by id, with no lookup by email", async () => {
    stubCalendar();
    await lark.schedule({ ...input, organizerId: "ou_alice" });
    expect(find("POST", "/users/batch_get_id")).toHaveLength(0);
    const attendees = (bodyJson(find("POST", "/attendees")[0]!) as { attendees: { type: string; user_id?: string }[] }).attendees;
    expect(attendees.find((a) => a.type === "user")?.user_id).toBe("ou_alice");
  });

  it("is told apart from an unknown email by an error code, so a caller can fall back", async () => {
    stubCalendar({ [USER_LOOKUP_ROUTE]: () => ok({ user_list: [{ email: "recruiter@agency.example" }] }) });
    const { ORGANIZER_UNKNOWN } = await import("@/lib/meetings/types");
    const e = await failure(lark.schedule(input));
    expect(e.code).toBe(ORGANIZER_UNKNOWN);
  });
});

describe("sign in with Lark", () => {
  it("sends people to the accounts host with the app id, the return address and the state, and no secret", async () => {
    const { larkAuthorizeUrl } = await import("@/lib/meetings/lark");
    const url = new URL(larkAuthorizeUrl("state-123", "https://app.example.com/api/lark/callback"));
    expect(url.origin).toBe("https://accounts.larksuite.com");
    expect(url.pathname).toBe("/open-apis/authen/v1/authorize");
    expect(url.searchParams.get("client_id")).toBe(APP_ID);
    expect(url.searchParams.get("redirect_uri")).toBe("https://app.example.com/api/lark/callback");
    expect(url.searchParams.get("state")).toBe("state-123");
    expect(url.toString()).not.toContain(APP_SECRET);
  });

  it("follows the Feishu host when LARK_API_BASE points there", async () => {
    vi.stubEnv("LARK_API_BASE", "https://open.feishu.cn");
    vi.resetModules();
    const { larkAuthorizeUrl } = await import("@/lib/meetings/lark");
    expect(new URL(larkAuthorizeUrl("s", "https://a.example/cb")).origin).toBe("https://accounts.feishu.cn");
  });

  it("trades the code for a name and an id, and keeps the user's token to itself", async () => {
    const USER_TOKEN = "u-user-token-do-not-leak";
    stubCalendar({
      "POST /open-apis/authen/v2/oauth/token": () => json(200, { code: 0, access_token: USER_TOKEN, expires_in: 7200 }),
      "GET /open-apis/authen/v1/user_info": () => ok({ open_id: "ou_alice", name: "Alice Tan", en_name: "Alice" }),
    });
    const { larkPersonFromCode } = await import("@/lib/meetings/lark");
    const person = await larkPersonFromCode("one-time-code", "https://app.example.com/api/lark/callback");
    expect(person).toEqual({ openId: "ou_alice", name: "Alice Tan" });
    const exchange = calls.find((c) => c.url.endsWith("/authen/v2/oauth/token"))!;
    expect(bodyJson(exchange)).toMatchObject({ grant_type: "authorization_code", code: "one-time-code", client_id: APP_ID });
    expect(calls.find((c) => c.url.endsWith("/authen/v1/user_info"))!.headers.authorization).toBe(`Bearer ${USER_TOKEN}`);
  });

  it("fails without leaking when the code is refused", async () => {
    stubCalendar({ "POST /open-apis/authen/v2/oauth/token": () => json(400, { code: 20064, error: "invalid_grant", error_description: `bad code ${APP_SECRET}` }) });
    const { larkPersonFromCode } = await import("@/lib/meetings/lark");
    const e = await failure(larkPersonFromCode("expired", "https://app.example.com/api/lark/callback"));
    expectNoLeak(e);
    expect(e.message).not.toContain("expired");
  });
});

describe("busy()", () => {
  const FREEBUSY = "POST /open-apis/calendar/v4/freebusy/list";
  const from = new Date("2026-12-20T00:00:00Z");
  const to = new Date("2026-12-27T00:00:00Z");

  it("asks for one person's busy times in open_id terms and returns plain windows", async () => {
    stubCalendar({ [FREEBUSY]: () => ok({ freebusy_list: [{ start_time: "2026-12-21T03:00:00Z", end_time: "2026-12-21T04:00:00Z" }] }) });
    const windows = await lark.busy!({ id: "ou_alice" }, from, to);
    expect(windows).toEqual([{ start: new Date("2026-12-21T03:00:00Z"), end: new Date("2026-12-21T04:00:00Z") }]);
    const call = find("POST", "/freebusy/list")[0]!;
    expect(new URL(call.url).searchParams.get("user_id_type")).toBe("open_id");
    expect(bodyJson(call)).toMatchObject({ user_id: "ou_alice", time_min: from.toISOString(), time_max: to.toISOString(), only_busy: true });
  });

  it("looks a person up by email when it has no id, and says so when they are not in Lark", async () => {
    stubCalendar({ [FREEBUSY]: () => ok({ freebusy_list: [] }) });
    expect(await lark.busy!({ email: "recruiter@agency.example" }, from, to)).toEqual([]);
    expect((bodyJson(find("POST", "/freebusy/list")[0]!) as { user_id: string }).user_id).toBe("ou_recruiter");

    stubCalendar({ [USER_LOOKUP_ROUTE]: () => ok({ user_list: [{}] }) });
    const e = await failure(lark.busy!({ email: "nobody@agency.example" }, from, to));
    expect(e.code).toBe("organizer_unknown");
  });

  it("treats an empty answer as free and a garbled time as an unreadable answer", async () => {
    stubCalendar({ [FREEBUSY]: () => ok({}) });
    expect(await lark.busy!({ id: "ou_alice" }, from, to)).toEqual([]);
    stubCalendar({ [FREEBUSY]: () => ok({ freebusy_list: [{ start_time: "not a time", end_time: "2026-12-21T04:00:00Z" }] }) });
    const e = await failure(lark.busy!({ id: "ou_alice" }, from, to));
    expectNoLeak(e);
  });

  it("maps a provider error without leaking", async () => {
    stubCalendar({ [FREEBUSY]: () => json(200, { code: 99991672, msg: `Access denied ${TOKEN}` }) });
    expectNoLeak(await failure(lark.busy!({ id: "ou_alice" }, from, to)));
  });
});

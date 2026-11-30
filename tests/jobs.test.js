import assert from "node:assert/strict";
import test from "node:test";
import { onRequest } from "../functions/api/jobs.js";

class MemoryD1 {
    constructor(rows = []) {
        this.rows = new Map(rows.map((row) => [row.id, row]));
    }

    prepare(query) {
        let values = [];
        return {
            bind: (...boundValues) => {
                values = boundValues;
                return this.prepareBound(query, () => values);
            },
            ...this.prepareBound(query, () => values)
        };
    }

    prepareBound(query, getValues) {
        return {
            all: async () => {
                let results = [...this.rows.values()];
                if (query.includes("WHERE published = 1")) {
                    results = results.filter((row) => row.published === 1);
                }
                results.sort((first, second) => Date.parse(second.created_at) - Date.parse(first.created_at));
                return { results };
            },
            first: async () => {
                const [id] = getValues();
                const row = this.rows.get(id);
                return row ? { created_at: row.created_at } : null;
            },
            run: async () => {
                const values = getValues();
                if (query.startsWith("INSERT")) {
                    const [id, title, company, location, description, work_type, apply_url, published, created_at] = values;
                    this.rows.set(id, { id, title, company, location, description, work_type, apply_url, published, created_at });
                    return { meta: { changes: 1 } };
                }
                if (query.startsWith("UPDATE")) {
                    const [title, company, location, description, work_type, apply_url, published, id] = values;
                    const existing = this.rows.get(id);
                    if (!existing) return { meta: { changes: 0 } };
                    this.rows.set(id, { ...existing, title, company, location, description, work_type, apply_url, published });
                    return { meta: { changes: 1 } };
                }
                if (query.startsWith("DELETE")) {
                    const [id] = values;
                    return { meta: { changes: Number(this.rows.delete(id)) } };
                }
                throw new Error(`Unexpected query: ${query}`);
            }
        };
    }
}

function request(path, method = "GET", body, cookie) {
    const headers = new Headers();
    if (body !== undefined) headers.set("Content-Type", "application/json");
    if (cookie) headers.set("Cookie", cookie);
    return new Request(`https://connect.example${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body)
    });
}

const envSecrets = {
    JOBS_ADMIN_PASSWORD: "a-secure-test-password",
    JOBS_SESSION_SECRET: "a-session-secret-that-is-long-enough-for-tests"
};

test("jobs API protects admin actions and supports listing CRUD", async () => {
    const existing = [
        {
            id: "11111111-1111-4111-8111-111111111111",
            title: "Published role",
            company: "Example",
            location: "Remote",
            description: "Published listing",
            work_type: "Remote",
            apply_url: null,
            published: 1,
            created_at: "2026-01-01T00:00:00.000Z"
        },
        {
            id: "22222222-2222-4222-8222-222222222222",
            title: "Draft role",
            company: "Example",
            location: "Hybrid",
            description: "Unpublished listing",
            work_type: "Hybrid",
            apply_url: null,
            published: 0,
            created_at: "2026-01-02T00:00:00.000Z"
        }
    ];
    const env = { ...envSecrets, DB: new MemoryD1(existing) };

    const publicResponse = await onRequest({ request: request("/api/jobs"), env });
    assert.deepEqual((await publicResponse.json()).jobs.map((job) => job.title), ["Published role"]);

    const protectedResponse = await onRequest({
        request: request("/api/jobs", "POST", { action: "delete", id: existing[0].id }),
        env
    });
    assert.equal(protectedResponse.status, 401);

    const loginResponse = await onRequest({
        request: request("/api/jobs", "POST", { action: "login", password: env.JOBS_ADMIN_PASSWORD }),
        env
    });
    assert.equal(loginResponse.status, 200);
    const cookie = loginResponse.headers.get("Set-Cookie").split(";")[0];
    assert.match(loginResponse.headers.get("Set-Cookie"), /HttpOnly; Secure; SameSite=Strict/);

    const adminResponse = await onRequest({ request: request("/api/jobs?admin=1", "GET", undefined, cookie), env });
    assert.deepEqual((await adminResponse.json()).jobs.map((job) => job.title), ["Draft role", "Published role"]);

    const job = {
        title: "New role",
        company: "Example",
        location: "Onsite",
        description: "A new listing",
        work_type: "Onsite",
        apply_url: null,
        published: true
    };
    const createResponse = await onRequest({
        request: request("/api/jobs", "POST", { action: "create", job }, cookie),
        env
    });
    assert.equal(createResponse.status, 201);
    const created = (await createResponse.json()).job;
    assert.equal(created.published, true);

    const updateResponse = await onRequest({
        request: request("/api/jobs", "POST", { action: "update", job: { ...job, id: created.id, title: "Updated role" } }, cookie),
        env
    });
    assert.equal(updateResponse.status, 200);
    assert.equal((await updateResponse.json()).job.title, "Updated role");

    const deleteResponse = await onRequest({
        request: request("/api/jobs", "POST", { action: "delete", id: created.id }, cookie),
        env
    });
    assert.deepEqual(await deleteResponse.json(), { deleted: true });
});

const cookieName = "connect_admin";
const sessionLifetimeSeconds = 8 * 60 * 60;
const allowedWorkTypes = new Set(["Remote", "Hybrid", "Onsite", "Internship", "Contract"]);
const encoder = new TextEncoder();

class HttpError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

function jsonResponse(body, status = 200, headers = {}) {
    return new Response(JSON.stringify(body), {
        status,
        headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store",
            ...headers
        }
    });
}

function requireAdminConfiguration(env) {
    const password = env.JOBS_ADMIN_PASSWORD;
    const sessionSecret = env.JOBS_SESSION_SECRET;
    if (typeof password !== "string" || password.length < 16
        || typeof sessionSecret !== "string" || sessionSecret.length < 32) {
        throw new HttpError(503, "Admin access is not configured. Set JOBS_ADMIN_PASSWORD and JOBS_SESSION_SECRET in Cloudflare.");
    }
    return { password, sessionSecret };
}

function requireDatabase(env) {
    if (!env.DB) {
        throw new HttpError(503, "Jobs storage is not configured. Bind the D1 database as DB in Cloudflare.");
    }
    return env.DB;
}

function encodeBase64Url(bytes) {
    let binary = "";
    for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function decodeBase64Url(value) {
    const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64 + "=".repeat((4 - base64.length % 4) % 4);
    const binary = atob(padded);
    return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

async function importSigningKey(secret) {
    return crypto.subtle.importKey(
        "raw",
        encoder.encode(secret),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign", "verify"]
    );
}

async function signExpiry(expiry, secret) {
    const key = await importSigningKey(secret);
    return encodeBase64Url(await crypto.subtle.sign("HMAC", key, encoder.encode(expiry)));
}

async function createSessionCookie(secret) {
    const expiry = String(Math.floor(Date.now() / 1000) + sessionLifetimeSeconds);
    const token = `${expiry}.${await signExpiry(expiry, secret)}`;
    return `${cookieName}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${sessionLifetimeSeconds}`;
}

function clearSessionCookie() {
    return `${cookieName}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;
}

async function hasAdminSession(request, secret) {
    const cookieHeader = request.headers.get("cookie") || "";
    const value = cookieHeader.split(";").map((part) => part.trim())
        .find((part) => part.startsWith(`${cookieName}=`))
        ?.slice(cookieName.length + 1);
    if (!value) return false;

    const separator = value.indexOf(".");
    if (separator < 1) return false;
    const expiry = value.slice(0, separator);
    const signature = value.slice(separator + 1);
    if (!/^\d+$/.test(expiry) || Number(expiry) <= Math.floor(Date.now() / 1000)) return false;

    try {
        const key = await importSigningKey(secret);
        return await crypto.subtle.verify("HMAC", key, decodeBase64Url(signature), encoder.encode(expiry));
    } catch {
        return false;
    }
}

async function readBody(request) {
    const text = await request.text();
    if (text.length > 12000) throw new HttpError(413, "Request is too large.");
    try {
        return JSON.parse(text);
    } catch {
        throw new HttpError(400, "Request body must be valid JSON.");
    }
}

function validateJob(input) {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
        throw new HttpError(400, "Job details are required.");
    }

    const textFields = ["title", "company", "location", "description"];
    const job = {};
    for (const field of textFields) {
        if (typeof input[field] !== "string" || !input[field].trim()) {
            throw new HttpError(400, `${field} is required.`);
        }
        const value = input[field].trim();
        const maximum = field === "description" ? 5000 : 160;
        if (value.length > maximum) throw new HttpError(400, `${field} is too long.`);
        job[field] = value;
    }

    if (!allowedWorkTypes.has(input.work_type)) {
        throw new HttpError(400, "Choose a valid work type.");
    }
    if (typeof input.published !== "boolean") {
        throw new HttpError(400, "Choose whether to publish this job.");
    }
    job.work_type = input.work_type;
    job.published = input.published;

    if (input.apply_url === null || input.apply_url === "") {
        job.apply_url = null;
    } else {
        if (typeof input.apply_url !== "string") throw new HttpError(400, "Application link is invalid.");
        let url;
        try {
            url = new URL(input.apply_url);
        } catch {
            throw new HttpError(400, "Application link must be a valid HTTP or HTTPS URL.");
        }
        if (url.protocol !== "http:" && url.protocol !== "https:") {
            throw new HttpError(400, "Application link must use HTTP or HTTPS.");
        }
        job.apply_url = url.href;
    }
    return job;
}

function validateId(id) {
    if (typeof id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
        throw new HttpError(400, "Job ID is invalid.");
    }
    return id;
}

function toJob(row) {
    return { ...row, published: row.published === 1 };
}

async function handleGet(request, env) {
    const database = requireDatabase(env);
    const wantsAdmin = new URL(request.url).searchParams.get("admin") === "1";
    if (wantsAdmin) {
        const { sessionSecret } = requireAdminConfiguration(env);
        if (!(await hasAdminSession(request, sessionSecret))) {
            return jsonResponse({ error: "401: Sign in is required." }, 401);
        }
    }

    const query = wantsAdmin
        ? "SELECT * FROM jobs ORDER BY created_at DESC"
        : "SELECT * FROM jobs WHERE published = 1 ORDER BY created_at DESC";
    const { results } = await database.prepare(query).all();
    return jsonResponse({ jobs: results.map(toJob) });
}

async function handlePost(request, env) {
    const body = await readBody(request);
    if (!body || typeof body.action !== "string") {
        throw new HttpError(400, "Action is required.");
    }

    if (body.action === "login") {
        const { password, sessionSecret } = requireAdminConfiguration(env);
        const passwordHash = await crypto.subtle.digest("SHA-256", encoder.encode(password));
        const submittedHash = await crypto.subtle.digest(
            "SHA-256",
            encoder.encode(typeof body.password === "string" ? body.password : "")
        );
        const expected = new Uint8Array(passwordHash);
        const provided = new Uint8Array(submittedHash);
        let difference = 0;
        for (let index = 0; index < expected.length; index += 1) {
            difference |= expected[index] ^ provided[index];
        }
        if (difference !== 0) throw new HttpError(401, "Incorrect admin password.");
        return jsonResponse(
            { authenticated: true },
            200,
            { "Set-Cookie": await createSessionCookie(sessionSecret) }
        );
    }

    if (body.action === "logout") {
        return jsonResponse({ authenticated: false }, 200, { "Set-Cookie": clearSessionCookie() });
    }

    const { sessionSecret } = requireAdminConfiguration(env);
    if (!(await hasAdminSession(request, sessionSecret))) {
        throw new HttpError(401, "Admin sign-in has expired. Sign in again.");
    }

    const database = requireDatabase(env);
    if (body.action === "create") {
        const job = validateJob(body.job);
        job.id = crypto.randomUUID();
        job.created_at = new Date().toISOString();
        await database.prepare(
            `INSERT INTO jobs (id, title, company, location, description, work_type, apply_url, published, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
            job.id, job.title, job.company, job.location, job.description, job.work_type,
            job.apply_url, Number(job.published), job.created_at
        ).run();
        return jsonResponse({ job }, 201);
    }

    if (body.action === "update") {
        const id = validateId(body.job?.id);
        const job = validateJob(body.job);
        const result = await database.prepare(
            `UPDATE jobs
             SET title = ?, company = ?, location = ?, description = ?, work_type = ?, apply_url = ?, published = ?
             WHERE id = ?`
        ).bind(
            job.title, job.company, job.location, job.description, job.work_type,
            job.apply_url, Number(job.published), id
        ).run();
        if (result.meta.changes === 0) throw new HttpError(404, "Job listing was not found.");
        const existing = await database.prepare("SELECT created_at FROM jobs WHERE id = ?").bind(id).first();
        return jsonResponse({ job: { ...job, id, created_at: existing.created_at } });
    }

    if (body.action === "delete") {
        const id = validateId(body.id);
        const result = await database.prepare("DELETE FROM jobs WHERE id = ?").bind(id).run();
        if (result.meta.changes === 0) throw new HttpError(404, "Job listing was not found.");
        return jsonResponse({ deleted: true });
    }

    throw new HttpError(400, "Unknown action.");
}

export async function onRequest({ request, env }) {
    try {
        if (request.method === "GET") return await handleGet(request, env);
        if (request.method === "POST") return await handlePost(request, env);
        return jsonResponse({ error: "Method not allowed." }, 405, { Allow: "GET, POST" });
    } catch (error) {
        if (error instanceof HttpError) return jsonResponse({ error: error.message }, error.status);
        console.error("Jobs function failed:", error);
        return jsonResponse({ error: "The jobs service could not complete the request. Check the Cloudflare function logs." }, 500);
    }
}

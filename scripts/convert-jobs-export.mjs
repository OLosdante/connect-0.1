import { readFile, writeFile } from "node:fs/promises";

const inputPath = process.argv[2];
const outputPath = process.argv[3] || "jobs-import.sql";

if (!inputPath) {
    throw new Error("Usage: node scripts/convert-jobs-export.mjs <jobs-export.json> [jobs-import.sql]");
}

function sqlText(value) {
    return `'${value.replace(/'/g, "''")}'`;
}

const data = JSON.parse(await readFile(inputPath, "utf8"));
if (!data || !Array.isArray(data.jobs)) {
    throw new Error("Export must be a JSON object with a jobs array.");
}

const statements = data.jobs.map((job, index) => {
    const textFields = ["id", "title", "company", "location", "description", "work_type", "created_at"];
    if (!job || textFields.some((field) => typeof job[field] !== "string")
        || typeof job.published !== "boolean"
        || (job.apply_url !== null && typeof job.apply_url !== "string")) {
        throw new Error(`Job at index ${index} has an invalid shape.`);
    }

    const values = [
        job.id, job.title, job.company, job.location, job.description, job.work_type,
        job.apply_url, Number(job.published), job.created_at
    ].map((value) => {
        if (value === null) return "NULL";
        if (typeof value === "number") return String(value);
        return sqlText(value);
    });

    return `INSERT INTO jobs (id, title, company, location, description, work_type, apply_url, published, created_at)
VALUES (${values.join(", ")})
ON CONFLICT(id) DO UPDATE SET
    title = excluded.title,
    company = excluded.company,
    location = excluded.location,
    description = excluded.description,
    work_type = excluded.work_type,
    apply_url = excluded.apply_url,
    published = excluded.published,
    created_at = excluded.created_at;`;
});

await writeFile(outputPath, `${statements.join("\n\n")}\n`, "utf8");
console.log(`Converted ${statements.length} job listing(s) to ${outputPath}.`);

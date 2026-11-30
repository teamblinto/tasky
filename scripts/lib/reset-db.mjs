// Dev/test helper: drops and recreates a database named in DATABASE_URL.
// Refuses anything that isn't on localhost.
import pg from "pg";
const url = new URL(process.env.DATABASE_URL);
if (!["localhost", "127.0.0.1"].includes(url.hostname)) throw new Error("reset-db only runs against localhost");
const name = url.pathname.slice(1);
const admin = new URL(url);
admin.pathname = "/postgres";
const c = new pg.Client(admin.toString());
await c.connect();
await c.query(`drop database if exists "${name}" with (force)`);
await c.query(`create database "${name}"`);
await c.end();
console.log(`reset ${name}`);

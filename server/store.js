// Tiny JSON-file store for demo tasks. No database needed for the demo;
// the chain is the source of truth for money, this file is only the UI state.
const fs = require("fs");
const path = require("path");

const DATA_DIR = path.join(__dirname, "..", "data");
const DATA_FILE = path.join(DATA_DIR, "tasks.json");

function load() {
  try {
    return JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
  } catch {
    return { tasks: [] };
  }
}

function save(db) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(DATA_FILE, JSON.stringify(db, null, 2));
}

function listTasks() {
  return load().tasks;
}

function getTask(id) {
  return load().tasks.find((t) => t.id === id) || null;
}

function createTask(task) {
  const db = load();
  db.tasks.push(task);
  save(db);
  return task;
}

function updateTask(id, patch) {
  const db = load();
  const task = db.tasks.find((t) => t.id === id);
  if (!task) return null;
  Object.assign(task, patch);
  task.updatedAt = new Date().toISOString();
  save(db);
  return task;
}

module.exports = { listTasks, getTask, createTask, updateTask };

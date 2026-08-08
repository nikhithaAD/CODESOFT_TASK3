const API = "/api";

const state = {
  token: localStorage.getItem("taskflow_token") || null,
  user: JSON.parse(localStorage.getItem("taskflow_user") || "null"),
  page: 1,
  perPage: 6,
  editingId: null,
};

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => document.querySelectorAll(sel);

function showToast(message, isError = false) {
  const toast = $("#toast");
  toast.textContent = message;
  toast.classList.toggle("error", isError);
  toast.classList.remove("hidden");
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => toast.classList.add("hidden"), 2600);
}

async function api(path, { method = "GET", body } = {}) {
  const headers = { "Content-Type": "application/json" };
  if (state.token) headers["Authorization"] = `Bearer ${state.token}`;

  const res = await fetch(`${API}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });

  let data = {};
  try { data = await res.json(); } catch (_) {}

  if (!res.ok) {
    const err = new Error(data.message || "Something went wrong");
    err.status = res.status;
    err.errors = data.errors || {};
    throw err;
  }
  return data;
}

/* ---------------- AUTH VIEW ---------------- */

function switchAuthTab(tab) {
  $$(".auth-tab").forEach((t) => t.classList.toggle("active", t.dataset.tab === tab));
  $("#login-form").classList.toggle("hidden", tab !== "login");
  $("#register-form").classList.toggle("hidden", tab !== "register");
}

$$(".auth-tab").forEach((t) => t.addEventListener("click", () => switchAuthTab(t.dataset.tab)));

$("#login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const errorEl = document.querySelector('[data-error-for="login"]');
  errorEl.textContent = "";
  try {
    const data = await api("/auth/login", {
      method: "POST",
      body: { email: fd.get("email"), password: fd.get("password") },
    });
    onAuthSuccess(data);
  } catch (err) {
    errorEl.textContent = err.message;
  }
});

$("#register-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const errorEl = document.querySelector('[data-error-for="register"]');
  errorEl.textContent = "";
  try {
    const data = await api("/auth/register", {
      method: "POST",
      body: { name: fd.get("name"), email: fd.get("email"), password: fd.get("password") },
    });
    onAuthSuccess(data);
  } catch (err) {
    const firstError = Object.values(err.errors || {})[0];
    errorEl.textContent = firstError || err.message;
  }
});

function onAuthSuccess(data) {
  state.token = data.token;
  state.user = data.user;
  localStorage.setItem("taskflow_token", state.token);
  localStorage.setItem("taskflow_user", JSON.stringify(state.user));
  showApp();
}

$("#logout-btn").addEventListener("click", () => {
  state.token = null;
  state.user = null;
  localStorage.removeItem("taskflow_token");
  localStorage.removeItem("taskflow_user");
  showAuth();
});

function showAuth() {
  $("#auth-view").classList.remove("hidden");
  $("#app-view").classList.add("hidden");
}

function showApp() {
  $("#auth-view").classList.add("hidden");
  $("#app-view").classList.remove("hidden");
  $("#user-name-label").textContent = state.user?.name || "there";
  state.page = 1;
  loadTasks();
}

/* ---------------- TASK LIST ---------------- */

function buildQuery() {
  const params = new URLSearchParams();
  const search = $("#search-input").value.trim();
  const priority = $("#filter-priority").value;
  const completed = $("#filter-status").value;
  const sortBy = $("#sort-by").value;

  if (search) params.set("search", search);
  if (priority) params.set("priority", priority);
  if (completed) params.set("completed", completed);
  params.set("sort_by", sortBy);
  params.set("order", sortBy === "title" ? "asc" : "desc");
  params.set("page", state.page);
  params.set("per_page", state.perPage);
  return params.toString();
}

async function loadTasks() {
  try {
    const data = await api(`/tasks?${buildQuery()}`);
    renderTasks(data.tasks);
    renderPager(data.pagination);
    renderStats(data.tasks, data.pagination);
  } catch (err) {
    if (err.status === 401) return showAuth();
    showToast(err.message, true);
  }
}

function priorityGlyph(p) {
  return { high: "!", medium: "•", low: "·" }[p] || "•";
}

function renderTasks(tasks) {
  const list = $("#task-list");
  list.innerHTML = "";
  $("#empty-state").classList.toggle("hidden", tasks.length > 0);

  for (const task of tasks) {
    const card = document.createElement("div");
    card.className = `task-card ${task.completed ? "completed" : ""}`;
    card.dataset.priority = task.priority;

    card.innerHTML = `
      <button class="tick ${task.completed ? "checked" : ""}" title="Toggle complete">${task.completed ? "✓" : ""}</button>
      <div class="task-body">
        <p class="task-title">${escapeHtml(task.title)}</p>
        ${task.description ? `<p class="task-desc">${escapeHtml(task.description)}</p>` : ""}
        <div class="task-meta">
          <span class="pill">${priorityGlyph(task.priority)} ${task.priority}</span>
          <span class="pill">${escapeHtml(task.category || "General")}</span>
          ${task.due_date ? `<span class="pill ${task.is_overdue ? "overdue" : ""}">${task.is_overdue ? "overdue · " : "due "}${task.due_date}</span>` : ""}
        </div>
      </div>
      <div class="task-actions">
        <button class="icon-btn edit-btn" title="Edit">✎</button>
        <button class="icon-btn delete-btn" title="Delete">✕</button>
      </div>
    `;

    card.querySelector(".tick").addEventListener("click", () => toggleTask(task.id));
    card.querySelector(".edit-btn").addEventListener("click", () => openModal(task));
    card.querySelector(".delete-btn").addEventListener("click", () => deleteTask(task.id));

    list.appendChild(card);
  }
}

function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str;
  return div.innerHTML;
}

function renderPager(pagination) {
  $("#page-label").textContent = `Page ${pagination.page} of ${Math.max(pagination.total_pages, 1)}`;
  $("#prev-page").disabled = !pagination.has_prev;
  $("#next-page").disabled = !pagination.has_next;
}

function renderStats(tasks, pagination) {
  // Fetch a lightweight full count for accurate stats by asking API without pagination limits is heavier;
  // instead derive from current page + total for a reasonable at-a-glance view.
  const total = pagination.total_items;
  const openOnPage = tasks.filter((t) => !t.completed).length;
  const doneOnPage = tasks.filter((t) => t.completed).length;
  const overdueOnPage = tasks.filter((t) => t.is_overdue).length;

  $("#stat-total").textContent = total;
  $("#stat-open").textContent = openOnPage;
  $("#stat-done").textContent = doneOnPage;
  $("#stat-overdue").textContent = overdueOnPage;
}

$("#prev-page").addEventListener("click", () => { state.page = Math.max(state.page - 1, 1); loadTasks(); });
$("#next-page").addEventListener("click", () => { state.page += 1; loadTasks(); });

let debounceTimer;
$("#search-input").addEventListener("input", () => {
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => { state.page = 1; loadTasks(); }, 350);
});
["#filter-priority", "#filter-status", "#sort-by"].forEach((sel) => {
  $(sel).addEventListener("change", () => { state.page = 1; loadTasks(); });
});

/* ---------------- TASK MODAL ---------------- */

function openModal(task = null) {
  state.editingId = task ? task.id : null;
  $("#modal-title").textContent = task ? "Edit task" : "New task";
  const form = $("#task-form");
  form.reset();
  document.querySelector('[data-error-for="task"]').textContent = "";

  if (task) {
    form.title.value = task.title;
    form.description.value = task.description || "";
    form.category.value = task.category || "";
    form.priority.value = task.priority;
    form.due_date.value = task.due_date || "";
  }
  $("#task-modal").classList.remove("hidden");
  form.title.focus();
}

function closeModal() {
  $("#task-modal").classList.add("hidden");
  state.editingId = null;
}

$("#new-task-btn").addEventListener("click", () => openModal());
$("#cancel-modal").addEventListener("click", closeModal);
$("#task-modal").addEventListener("click", (e) => { if (e.target.id === "task-modal") closeModal(); });

$("#task-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const errorEl = document.querySelector('[data-error-for="task"]');
  errorEl.textContent = "";

  const payload = {
    title: fd.get("title"),
    description: fd.get("description"),
    category: fd.get("category") || "General",
    priority: fd.get("priority"),
    due_date: fd.get("due_date") || null,
  };

  try {
    if (state.editingId) {
      await api(`/tasks/${state.editingId}`, { method: "PUT", body: payload });
      showToast("Task updated");
    } else {
      await api("/tasks", { method: "POST", body: payload });
      showToast("Task created");
    }
    closeModal();
    loadTasks();
  } catch (err) {
    const firstError = Object.values(err.errors || {})[0];
    errorEl.textContent = firstError || err.message;
  }
});

async function toggleTask(id) {
  try {
    await api(`/tasks/${id}/toggle`, { method: "PATCH" });
    loadTasks();
  } catch (err) {
    showToast(err.message, true);
  }
}

async function deleteTask(id) {
  if (!confirm("Delete this task? This cannot be undone.")) return;
  try {
    await api(`/tasks/${id}`, { method: "DELETE" });
    showToast("Task deleted");
    loadTasks();
  } catch (err) {
    showToast(err.message, true);
  }
}

/* ---------------- INIT ---------------- */

if (state.token && state.user) {
  showApp();
} else {
  showAuth();
}

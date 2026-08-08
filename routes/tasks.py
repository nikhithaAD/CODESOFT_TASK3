from datetime import datetime
from flask import Blueprint, request, jsonify
from flask_jwt_extended import jwt_required, get_jwt_identity
from sqlalchemy import or_
from models import db, Task, VALID_PRIORITIES

tasks_bp = Blueprint("tasks", __name__, url_prefix="/api/tasks")

SORTABLE_FIELDS = {
    "created_at": Task.created_at,
    "due_date": Task.due_date,
    "priority": Task.priority,
    "title": Task.title,
}


def current_user_id():
    return int(get_jwt_identity())


def parse_date(value):
    if not value:
        return None
    try:
        return datetime.strptime(value, "%Y-%m-%d").date()
    except ValueError:
        return "invalid"


def validate_task_payload(data, partial=False):
    errors = {}
    title = data.get("title")

    if not partial or "title" in data:
        if not title or not str(title).strip():
            errors["title"] = "Title is required."
        elif len(title) > 200:
            errors["title"] = "Title must be under 200 characters."

    if "priority" in data and data.get("priority") not in (None, "") and data.get("priority") not in VALID_PRIORITIES:
        errors["priority"] = f"Priority must be one of {', '.join(VALID_PRIORITIES)}."

    due_date_parsed = None
    if "due_date" in data and data.get("due_date"):
        due_date_parsed = parse_date(data.get("due_date"))
        if due_date_parsed == "invalid":
            errors["due_date"] = "due_date must be in YYYY-MM-DD format."

    return errors, due_date_parsed


@tasks_bp.get("")
@jwt_required()
def list_tasks():
    """
    List tasks for the current user with search, filter, sort, pagination
    ---
    tags: [Tasks]
    security: [{Bearer: []}]
    parameters:
      - {in: query, name: search, type: string}
      - {in: query, name: category, type: string}
      - {in: query, name: priority, type: string}
      - {in: query, name: completed, type: string}
      - {in: query, name: sort_by, type: string, default: created_at}
      - {in: query, name: order, type: string, default: desc}
      - {in: query, name: page, type: integer, default: 1}
      - {in: query, name: per_page, type: integer, default: 10}
    responses:
      200: {description: A page of tasks}
    """
    q = Task.query.filter_by(user_id=current_user_id())

    search = request.args.get("search", "").strip()
    if search:
        like = f"%{search}%"
        q = q.filter(or_(Task.title.ilike(like), Task.description.ilike(like)))

    category = request.args.get("category", "").strip()
    if category:
        q = q.filter(Task.category.ilike(category))

    priority = request.args.get("priority", "").strip()
    if priority:
        if priority not in VALID_PRIORITIES:
            return jsonify({"message": "Invalid priority filter", "errors": {"priority": f"Must be one of {', '.join(VALID_PRIORITIES)}"}}), 400
        q = q.filter(Task.priority == priority)

    completed = request.args.get("completed")
    if completed is not None and completed != "":
        if completed.lower() not in ("true", "false"):
            return jsonify({"message": "Invalid completed filter", "errors": {"completed": "Must be 'true' or 'false'"}}), 400
        q = q.filter(Task.completed == (completed.lower() == "true"))

    sort_by = request.args.get("sort_by", "created_at")
    if sort_by not in SORTABLE_FIELDS:
        return jsonify({"message": "Invalid sort_by", "errors": {"sort_by": f"Must be one of {', '.join(SORTABLE_FIELDS)}"}}), 400
    order = request.args.get("order", "desc").lower()
    column = SORTABLE_FIELDS[sort_by]
    q = q.order_by(column.asc() if order == "asc" else column.desc())

    try:
        page = max(int(request.args.get("page", 1)), 1)
        per_page = min(max(int(request.args.get("per_page", 10)), 1), 100)
    except ValueError:
        return jsonify({"message": "page and per_page must be integers"}), 400

    pagination = q.paginate(page=page, per_page=per_page, error_out=False)

    return jsonify({
        "tasks": [t.to_dict() for t in pagination.items],
        "pagination": {
            "page": pagination.page,
            "per_page": pagination.per_page,
            "total_items": pagination.total,
            "total_pages": pagination.pages,
            "has_next": pagination.has_next,
            "has_prev": pagination.has_prev,
        }
    }), 200


@tasks_bp.post("")
@jwt_required()
def create_task():
    """
    Create a new task
    ---
    tags: [Tasks]
    security: [{Bearer: []}]
    parameters:
      - in: body
        name: body
        schema:
          type: object
          required: [title]
          properties:
            title: {type: string}
            description: {type: string}
            category: {type: string}
            priority: {type: string, enum: [low, medium, high]}
            due_date: {type: string, example: "2026-08-20"}
    responses:
      201: {description: Task created}
      400: {description: Validation error}
    """
    data = request.get_json(silent=True) or {}
    errors, due_date_parsed = validate_task_payload(data)
    if errors:
        return jsonify({"message": "Validation failed", "errors": errors}), 400

    task = Task(
        title=data.get("title").strip(),
        description=(data.get("description") or "").strip(),
        category=(data.get("category") or "General").strip(),
        priority=data.get("priority") or "medium",
        due_date=due_date_parsed if due_date_parsed and due_date_parsed != "invalid" else None,
        user_id=current_user_id(),
    )
    db.session.add(task)
    db.session.commit()
    return jsonify({"message": "Task created", "task": task.to_dict()}), 201


def get_owned_task_or_none(task_id):
    return Task.query.filter_by(id=task_id, user_id=current_user_id()).first()


@tasks_bp.get("/<int:task_id>")
@jwt_required()
def get_task(task_id):
    """
    Get a single task
    ---
    tags: [Tasks]
    security: [{Bearer: []}]
    parameters:
      - {in: path, name: task_id, type: integer, required: true}
    responses:
      200: {description: Task found}
      404: {description: Task not found}
    """
    task = get_owned_task_or_none(task_id)
    if not task:
        return jsonify({"message": "Task not found"}), 404
    return jsonify({"task": task.to_dict()}), 200


@tasks_bp.put("/<int:task_id>")
@jwt_required()
def update_task(task_id):
    """
    Update a task (full or partial)
    ---
    tags: [Tasks]
    security: [{Bearer: []}]
    parameters:
      - {in: path, name: task_id, type: integer, required: true}
      - in: body
        name: body
        schema:
          type: object
          properties:
            title: {type: string}
            description: {type: string}
            category: {type: string}
            priority: {type: string}
            due_date: {type: string}
            completed: {type: boolean}
    responses:
      200: {description: Task updated}
      400: {description: Validation error}
      404: {description: Task not found}
    """
    task = get_owned_task_or_none(task_id)
    if not task:
        return jsonify({"message": "Task not found"}), 404

    data = request.get_json(silent=True) or {}
    errors, due_date_parsed = validate_task_payload(data, partial=True)
    if errors:
        return jsonify({"message": "Validation failed", "errors": errors}), 400

    if "title" in data:
        task.title = data["title"].strip()
    if "description" in data:
        task.description = (data["description"] or "").strip()
    if "category" in data:
        task.category = (data["category"] or "General").strip()
    if "priority" in data and data["priority"]:
        task.priority = data["priority"]
    if "due_date" in data:
        task.due_date = due_date_parsed if due_date_parsed and due_date_parsed != "invalid" else None
    if "completed" in data:
        task.completed = bool(data["completed"])

    db.session.commit()
    return jsonify({"message": "Task updated", "task": task.to_dict()}), 200


@tasks_bp.patch("/<int:task_id>/toggle")
@jwt_required()
def toggle_task(task_id):
    """
    Toggle a task's completed status
    ---
    tags: [Tasks]
    security: [{Bearer: []}]
    parameters:
      - {in: path, name: task_id, type: integer, required: true}
    responses:
      200: {description: Task toggled}
      404: {description: Task not found}
    """
    task = get_owned_task_or_none(task_id)
    if not task:
        return jsonify({"message": "Task not found"}), 404
    task.completed = not task.completed
    db.session.commit()
    return jsonify({"message": "Task updated", "task": task.to_dict()}), 200


@tasks_bp.delete("/<int:task_id>")
@jwt_required()
def delete_task(task_id):
    """
    Delete a task
    ---
    tags: [Tasks]
    security: [{Bearer: []}]
    parameters:
      - {in: path, name: task_id, type: integer, required: true}
    responses:
      200: {description: Task deleted}
      404: {description: Task not found}
    """
    task = get_owned_task_or_none(task_id)
    if not task:
        return jsonify({"message": "Task not found"}), 404
    db.session.delete(task)
    db.session.commit()
    return jsonify({"message": "Task deleted"}), 200

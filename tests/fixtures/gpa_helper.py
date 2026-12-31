"""Utility module for computing weighted grade-point averages."""


def calculate_gpa(credits, grade_points):
    """Return weighted GPA rounded to two decimal places."""
    if not credits or len(credits) != len(grade_points):
        raise ValueError("Credits and grade points must be non-empty and equal length.")
    total_credits = sum(credits)
    if total_credits <= 0:
        raise ValueError("Total credits must be positive.")
    weighted = sum(c * g for c, g in zip(credits, grade_points))
    return round(weighted / total_credits, 2)

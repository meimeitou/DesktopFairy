---
name: find-skills
description: Helps users discover and install agent skills when they ask questions like "how do I do X", "find a skill for X", "is there a skill that can...", or express interest in extending capabilities. This skill should be used when the user is looking for functionality that might exist as an installable skill.
---

# Find Skills

This skill helps you discover and install skills from the open agent skills ecosystem.

## When to Use This Skill

Use this skill when the user:

- Asks "how do I do X" where X might be a common task with an existing skill
- Says "find a skill for X" or "is there a skill for X"
- Asks "can you do X" where X is a specialized capability
- Expresses interest in extending agent capabilities
- Wants to search for tools, templates, or workflows
- Mentions they wish they had help with a specific domain (design, testing, deployment, etc.)

## Search in DesktopFairy

Use the DesktopFairy `Skills` tool with `action: "search"` and a short task-specific query. Search returns the marketplace identifier to use for installation. Browse [skills.sh](https://skills.sh/) when you need more information about a result.

```json
{"action":"search","query":"React performance"}
```

## Recommend a Skill

Check that the skill actually fits the user's task. Inspect its source repository and skill description. Give the user the exact marketplace identifier, the source, and a short description of what the skill adds. Include a link when available.

## Install an Approved Skill

When the user asks you to install a specific result, call the DesktopFairy `Skills` tool. Use the identifier from the search result, without rewriting the repository or skill name. Wait for the app's approval result before reporting installation as complete.

```json
{"action":"install","identifier":"vercel-labs/agent-skills@react-best-practices"}
```

After installation, the user can enable the skill in Settings or select it for a single request.

## If Search Finds No Match

Try one more specific or alternate query. If you still find no useful result, help with the task directly. If the user wants to create a skill, use the DesktopFairy skill creation workflow.

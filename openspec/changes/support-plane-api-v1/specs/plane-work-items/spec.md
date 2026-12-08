## MODIFIED Requirements

### Requirement: Connect to a Plane workspace
The plugin SHALL connect to one Plane workspace, given a server (Plane Cloud by default, or a self-hosted URL), a workspace slug and a personal access token. It SHALL validate them against the server before it saves anything. It SHALL accept a server that serves Plane API v2 and one that serves only API v1, and SHALL keep the flavor that answered for every later request.

#### Scenario: Successful connect
- **WHEN** the user submits a valid server, slug and token
- **THEN** the plugin shows the connected user and workspace, and loads the list of open items

#### Scenario: Invalid token
- **WHEN** the server answers the validation request with 401
- **THEN** the plugin saves nothing and shows that the token is invalid

#### Scenario: Unknown workspace
- **WHEN** the server answers the list request for the slug with 404
- **THEN** the plugin saves nothing and shows that the workspace was not found

#### Scenario: Server without API v2
- **WHEN** the server serves neither Plane API v2 nor API v1: an HTML page, or a route-not-found 404 for both `users/me` paths
- **THEN** the plugin saves nothing and shows that the server is not supported

## ADDED Requirements

### Requirement: Read items on a server that serves only API v1
On a server that serves only API v1, the plugin SHALL read each project's issues itself, filter them to the signed-in user's open items and order them by update time, because v1 applies none of those filters. Every item SHALL carry the key composed from its project's identifier and its `sequence_id`. A project or page it cannot read SHALL keep the items already read and mark the list partial; a failing first page SHALL fail the read.

#### Scenario: Items in two projects
- **WHEN** the workspace has the projects `WEB` and `OPS` and the signed-in user has one open item in each
- **THEN** the list shows `WEB-68` and `OPS-7`, newest first

#### Scenario: Items of someone else or in a completed state
- **WHEN** a project holds items assigned to another user, or in a completed state
- **THEN** they are not in the list, because the plugin filters them

#### Scenario: A later project cannot be read
- **WHEN** the request for a later project fails
- **THEN** the list keeps the items read so far and says that it is partial

#### Scenario: Opening an item
- **WHEN** the user opens `WEB-68` by its key, or a project-issue URL that carries the item's UUID
- **THEN** the item is read from the workspace route by its key, or from the project-scoped route by that UUID

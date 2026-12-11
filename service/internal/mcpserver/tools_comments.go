package mcpserver

import (
	"context"
	"fmt"
	"time"

	"github.com/google/jsonschema-go/jsonschema"
	"github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/s-frei/rezepte/service/internal/auth"
	"github.com/s-frei/rezepte/service/internal/recipe"
)

func init() {
	inputs["add_comment"] = input[addCommentIn](func(p map[string]*jsonschema.Schema) {
		p["body"].MinLength, p["body"].MaxLength = new(1), new(recipe.MaxCommentRunes)
	})
	tools = append(tools,
		tool{auth.ScopeRecipesRead, addListComments},
		tool{auth.ScopeRecipesWrite, addAddComment},
	)
}

type addCommentIn struct {
	getIn
	Body string `json:"body" jsonschema:"The comment, plain text, 1 to 2000 characters"`
}

type commentOut struct {
	Author    string     `json:"author"`
	Body      string     `json:"body"`
	CreatedAt time.Time  `json:"createdAt"`
	EditedAt  *time.Time `json:"editedAt,omitempty"`
	New       bool       `json:"new"`
	Photos    int        `json:"photos" jsonschema:"How many photos the comment has"`
}

// recipe loads the recipe named by exactly one of id or slug; idName is the
// tool's name for the id field, for the error message.
func (c caller) recipe(ctx context.Context, idName, id, slug string) (recipe.Recipe, error) {
	if (id == "") == (slug == "") {
		return recipe.Recipe{}, fmt.Errorf("pass exactly one of %s or slug", idName)
	}
	var r recipe.Recipe
	var err error
	if id != "" {
		r, err = c.svc.ByID(ctx, id)
	} else {
		r, err = c.svc.BySlug(ctx, slug)
	}
	if err != nil {
		return recipe.Recipe{}, toolError(ctx, fmt.Errorf("get recipe: %w", err))
	}
	return r, nil
}

func toCommentOut(c recipe.Comment) commentOut {
	author := "former member"
	if c.Author != nil {
		author = c.Author.DisplayName
	}
	return commentOut{Author: author, Body: c.Body, CreatedAt: c.CreatedAt, EditedAt: c.EditedAt, New: c.New, Photos: len(c.Images)}
}

func addListComments(s *mcp.Server, c caller) {
	mcp.AddTool(s, &mcp.Tool{
		Name:        "list_comments",
		Description: "Read a recipe's comments: what members wrote about cooking it, oldest first. new marks comments by others since the token owner last opened the recipe's comments in the app; reading here does not change that. Pass exactly one of id or slug.",
		Annotations: &mcp.ToolAnnotations{ReadOnlyHint: true, OpenWorldHint: new(false)},
	}, func(ctx context.Context, _ *mcp.CallToolRequest, in getIn) (*mcp.CallToolResult, any, error) {
		r, err := c.recipe(ctx, "id", in.ID, in.Slug)
		if err != nil {
			return nil, nil, err
		}
		list, err := c.svc.Comments(ctx, c.user, r.ID)
		if err != nil {
			return nil, nil, toolError(ctx, fmt.Errorf("list comments: %w", err))
		}
		out := make([]commentOut, 0, len(list))
		for _, e := range list {
			out = append(out, toCommentOut(e))
		}
		return nil, map[string]any{"comments": out}, nil
	})
}

func addAddComment(s *mcp.Server, c caller) {
	mcp.AddTool(s, &mcp.Tool{
		Name:        "add_comment",
		InputSchema: c.in["add_comment"],
		Description: "Write a comment on a recipe as the token owner, visible to everyone on the instance. Plain text, 1 to 2000 characters. Pass exactly one of id or slug.",
		Annotations: &mcp.ToolAnnotations{DestructiveHint: new(false), IdempotentHint: false, OpenWorldHint: new(false)},
	}, func(ctx context.Context, _ *mcp.CallToolRequest, in addCommentIn) (*mcp.CallToolResult, any, error) {
		r, err := c.recipe(ctx, "id", in.ID, in.Slug)
		if err != nil {
			return nil, nil, err
		}
		e, err := c.svc.AddComment(ctx, c.user, r.ID, in.Body, nil)
		if err != nil {
			return nil, nil, toolError(ctx, fmt.Errorf("add comment: %w", err))
		}
		return nil, toCommentOut(e), nil
	})
}

package console

import (
	"testing"

	"github.com/v1v4l4v1d4/studiowire/internal/i18n"
	"github.com/v1v4l4v1d4/studiowire/internal/studio"
)

func TestLocalCatalogPreservesDesktopData(t *testing.T) {
	sessions := []studio.Session{
		{ID: "1", Title: "未命名对话", Project: "未关联项目"},
		{ID: "2", Title: "无法登录", Project: "我的项目"},
	}
	source := studio.Catalog{Agents: []studio.AgentCatalog{{
		Sessions: sessions, Projects: []studio.Project{{Name: "未关联项目", Sessions: sessions}},
	}}}
	en := localCatalog(source, i18n.English).Agents[0]
	zh := localCatalog(source, i18n.Chinese).Agents[0]
	if en.Sessions[0].Title != "Untitled session" || en.Projects[0].Name != "No project" ||
		en.Projects[0].Sessions[0].Project != "No project" || en.Sessions[1] != sessions[1] {
		t.Fatalf("unexpected English catalog: %+v", en)
	}
	if zh.Sessions[0].Title != "未命名对话" || zh.Projects[0].Name != "未关联项目" ||
		zh.Projects[0].Sessions[0].Project != "未关联项目" || zh.Sessions[1].Title != "无法登录" {
		t.Fatalf("original catalog modified: %+v", zh)
	}
}

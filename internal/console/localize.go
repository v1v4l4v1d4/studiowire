package console

import (
	"slices"

	"github.com/v1v4l4v1d4/studiowire/internal/i18n"
	"github.com/v1v4l4v1d4/studiowire/internal/studio"
)

// The desktop index uses these two placeholders when metadata is missing.
// Only change what is displayed. The original snapshots stay in the node.
func localSession(s studio.Session, lang i18n.Language) studio.Session {
	if s.Title == "未命名对话" {
		s.Title = lang.Text(s.Title)
	}
	if s.Project == "未关联项目" {
		s.Project = lang.Text(s.Project)
	}
	s.StateDetail = lang.Text(s.StateDetail)
	s.DeliveryDetail = lang.Text(s.DeliveryDetail)
	return s
}

func localRoom(r *studio.Room, lang i18n.Language) {
	for id, s := range r.Members {
		r.Members[id] = localSession(s, lang)
	}
}

func localMessage(m *studio.Message, lang i18n.Language) {
	m.Detail = lang.Text(m.Detail)
	for i, d := range m.Deliveries {
		m.Deliveries[i].Detail = lang.Text(d.Detail)
	}
}

func localCatalog(c studio.Catalog, lang i18n.Language) studio.Catalog {
	if lang == i18n.Chinese {
		return c
	}
	sessions := func(ss []studio.Session) []studio.Session {
		out := slices.Clone(ss)
		for i, s := range out {
			out[i] = localSession(s, lang)
		}
		return out
	}
	c.Agents = slices.Clone(c.Agents)
	for i := range c.Agents {
		a := &c.Agents[i]
		a.Error = lang.Text(a.Error)
		a.Sessions = sessions(a.Sessions)
		a.Projects = slices.Clone(a.Projects)
		for j := range a.Projects {
			p := &a.Projects[j]
			if p.Name == "未关联项目" {
				p.Name = lang.Text(p.Name)
			}
			p.Sessions = sessions(p.Sessions)
		}
	}
	return c
}

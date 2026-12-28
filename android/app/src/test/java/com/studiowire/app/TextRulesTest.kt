package com.studiowire.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class TextRulesTest {
    @Test fun codeBodyDoesNotMatchFenceLanguage() {
        val source = "```go\ngo\n```"
        val map = SourceOffsets(source, "go")
        assertEquals(6, map.passage(0, 2)!!.start)
    }
    @Test fun selectionMatchesSourceAcrossFormattingAndDuplicates() {
        val source = "🍎 重复词\n\n第二行 **重复词** 和 `branch_id`"
        val visible = "🍎 重复词\n\n第二行 重复词 和 branch_id"
        val map = SourceOffsets(source, visible)
        val start = visible.lastIndexOf("重复词")
        val selection = map.passage(start + 3, start)!!
        assertEquals(source.lastIndexOf("重复词"), selection.start)
        assertEquals("重复词", selection.quote)
        assertEquals(start until start + 3, map.visible(selection.start, selection.end))
        assertEquals("branch_id", map.passage(visible.indexOf("branch"), visible.length)!!.quote)
        assertEquals("🍎", map.passage(0, 2)!!.quote)
        assertNull(map.passage(2, 2))
        assertEquals("🍎 重复词\n\n第二行 **重复词", map.passage(0, start + 3)!!.quote)
    }

    private val both = setOf("codex", "antigravity")

    @Test fun mentionsRespectMembershipAndBoundaries() {
        assertEquals("codex", recipient("今天发版", setOf("codex")))
        assertNull(explicitRecipient("今天发版", setOf("codex")))
        assertEquals("antigravity", recipient("请＠Antigravity，复核", both))
        assertEquals("codex", explicitRecipient("@Codex @codex", both))
        for (s in listOf("我@所有人 @Codex", "@DSH", "@all", "@codex @antigravity",
            "test@codex.dev", "@codex-tools", "https://site/@codex", "@Codex2")) {
            assertEquals(s, "all", recipient(s, both))
            assertNull(s, explicitRecipient(s, both))
        }
    }

    @Test fun inlineMath() {
        assertEquals("a \$\$x\$\$ b", markdownMath("a \$x\$ b"))
        assertEquals("\$\$x^2\$\$", markdownMath("\\(x^2\\)"))
        assertEquals("\$\$2 x + 1\$\$", markdownMath("\$2 x + 1\$"))
    }

    @Test fun blockMath() {
        val rendered = "公式\n\n\$\$\nx+y\n\$\$\n\n结束"
        assertEquals(rendered, markdownMath("公式\$\$x+y\$\$结束"))
        assertEquals(rendered, markdownMath("公式\\[ x+y \\]结束"))
    }

    @Test fun codeAndCurrencyStayLiteral() {
        for (s in listOf("\$5 到 \$10", "\\\$35", "`\$x\$`", "```tex\n\$\$x\$\$\n```", "    \$x\$", "~~~\n\\(x\\)\n~~~")) {
            assertEquals(s, s, markdownMath(s))
        }
    }

    @Test fun localArtifactLinksAndInlineImages() {
        assertEquals(
            LocalArtifactLink("/Users/demo/project/main.go", 45, 68),
            parseLocalArtifactHref("file:///Users/demo/project/main.go#L45-L68")
        )
        assertEquals(
            LocalArtifactLink("/Users/demo/my doc.md", 12, null),
            parseLocalArtifactHref("file:///Users/demo/my%20doc.md:12:4")
        )
        assertEquals(
            LocalArtifactLink("/Users/demo/中文 目录/图 1.png", 5, null),
            parseLocalArtifactHref("file:///Users/demo/中文 目录/图 1.png#L5")
        )
        assertEquals(
            LocalArtifactLink("~/notes/plan.md", 3, null),
            parseLocalArtifactHref("~/notes/plan.md#L3")
        )
        assertEquals(
            LocalArtifactLink("internal/studio/artifacts.go", 10, null),
            parseLocalArtifactHref("internal/studio/artifacts.go:10")
        )
        assertEquals(LocalArtifactLink("Makefile"), parseLocalArtifactHref("Makefile"))
        assertEquals(
            LocalArtifactLink("http://localhost:5173/app?tab=1#hash"),
            parseLocalArtifactHref("http://localhost:5173/app?tab=1#hash")
        )
        assertEquals(
            LocalArtifactLink("http://127.0.0.1:8080/"),
            parseLocalArtifactHref("http://127.0.0.1:8080")
        )
        assertEquals("/work/docs/spec.md", resolveSiblingPath("/work/docs/plan.md", "spec.md"))
        assertEquals("http://localhost:5173/demo", resolveSiblingPath("/work/docs/plan.md", "http://localhost:5173/demo"))
        for (web in listOf("https://console.sophist.dev/docs", "http://127.0.0.1:12307/", "https://localhost:5173/", "http://localhost:80/", "mailto:a@b.com", "#section", "github.com/org/repo")) {
            assertNull(web, parseLocalArtifactHref(web))
        }
        val imgs = extractLocalMarkdownImages("示意图：\n![架构](file:///tmp/arch.svg)\n![远端](https://example.com/a.png)\n![预览](http://localhost:5173/logo.png)\n![本地](/tmp/shot.png)")
        assertEquals(
            listOf(LocalMarkdownImage("架构", "/tmp/arch.svg"), LocalMarkdownImage("本地", "/tmp/shot.png")),
            imgs
        )
        val bareHits = findBareHttpUrls("请打开http://localhost:18765/app看看，文档见 (https://sophist.dev/docs)。")
        assertEquals(
            listOf("http://localhost:18765/app", "https://sophist.dev/docs"),
            bareHits.map { it.url },
        )
    }
}

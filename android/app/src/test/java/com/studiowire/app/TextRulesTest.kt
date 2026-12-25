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
}

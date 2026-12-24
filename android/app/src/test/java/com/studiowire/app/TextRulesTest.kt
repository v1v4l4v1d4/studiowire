package com.studiowire.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class TextRulesTest {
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

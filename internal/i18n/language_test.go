package i18n

import "testing"

func TestPrimaryLanguage(t *testing.T) {
	for header, want := range map[string]Language{
		"": English, "en-US": English, "de-DE, zh;q=0.8": English, "*": English,
		"zh": Chinese, "zh_CN.UTF-8": Chinese, "zh-Hant-HK": Chinese, "ZH-TW, en": Chinese,
	} {
		if got := Parse(header); got != want {
			t.Errorf("Parse(%q) = %q, want %q", header, got, want)
		}
	}
}

func TestLocalLanguage(t *testing.T) {
	t.Setenv("LANG", "zh_CN.UTF-8")
	t.Setenv("LC_MESSAGES", "en_US.UTF-8")
	t.Setenv("LC_ALL", "")
	if got := Local("需要访问密钥"); got != "An access key is required." {
		t.Fatal(got)
	}
	t.Setenv("LC_ALL", "zh_HK.UTF-8")
	if got := Local("需要访问密钥"); got != "需要访问密钥" {
		t.Fatal(got)
	}
}

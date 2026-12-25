package com.studiowire.app

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

@Composable
private fun ProfileLabel(profile: HubProfile, modifier: Modifier) {
    val label = profile.name.ifBlank {
        stringResource(if (profile.origin == OFFICIAL_HUB) R.string.official_hub else R.string.hub_profile)
    }
    Column(modifier, verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(label, color = Ink, fontWeight = FontWeight.Bold, fontSize = 15.sp,
            maxLines = 1, overflow = TextOverflow.Ellipsis)
        Text(profile.origin, color = Muted, fontSize = 13.sp, lineHeight = 17.sp)
    }
}

@Composable
fun ProfileButton(profile: HubProfile, choose: () -> Unit) {
    Row(Modifier.fillMaxWidth().panel(Color.White, 14, false)
        .clickable(onClickLabel = stringResource(R.string.switch_profile), onClick = choose)
        .padding(12.dp), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        Box(Modifier.panel(Lilac, 10, false).size(34.dp), contentAlignment = Alignment.Center) {
            WireIcon(R.drawable.ic_waypoints, tint = Ink)
        }
        ProfileLabel(profile, Modifier.weight(1f))
        WireIcon(R.drawable.ic_chevron_down, stringResource(R.string.switch_profile), tint = Ink)
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ProfilePicker(profiles: HubProfiles, dismiss: () -> Unit, apply: (HubProfiles) -> Unit) {
    // null shows the list, an empty origin starts a new profile.
    var editing by rememberSaveable { mutableStateOf<String?>(null) }
    ModalBottomSheet(onDismissRequest = dismiss, containerColor = Paper,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Column(Modifier.fillMaxWidth().imePadding().verticalScroll(rememberScrollState())
            .padding(start = 20.dp, end = 20.dp, bottom = 20.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)) {
            val origin = editing
            if (origin == null) {
                Text(stringResource(R.string.hub_profiles), fontWeight = FontWeight.Black, fontSize = 21.sp)
                for (profile in profiles.items) {
                    val current = profile.origin == profiles.active
                    Row(Modifier.fillMaxWidth().panel(if (current) Rail else Color.White, 14, false),
                        verticalAlignment = Alignment.CenterVertically) {
                        Row(Modifier.weight(1f).clickable {
                            if (current) dismiss() else apply(profiles.select(profile.origin))
                        }.padding(12.dp), verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            if (current) WireIcon(R.drawable.ic_check, stringResource(R.string.current_profile), 18, Green)
                            else Spacer(Modifier.width(18.dp))
                            ProfileLabel(profile, Modifier.weight(1f))
                        }
                        IconButton({ editing = profile.origin }) {
                            WireIcon(R.drawable.ic_settings, stringResource(R.string.edit_named_profile, profile.origin))
                        }
                    }
                }
                Button({ editing = "" }, Modifier.fillMaxWidth().heightIn(min = 48.dp),
                    shape = round, border = stroke, colors = ButtonDefaults.buttonColors(containerColor = Sun, contentColor = Ink)) {
                    WireIcon(R.drawable.ic_plus)
                    Text(stringResource(R.string.new_profile), Modifier.padding(start = 6.dp), fontWeight = FontWeight.Bold)
                }
                if (profiles.items.none { it.origin == OFFICIAL_HUB }) {
                    TextButton({ apply(profiles.save(null, HubProfile(OFFICIAL_HUB))) }, Modifier.align(Alignment.CenterHorizontally)) {
                        Text(stringResource(R.string.add_official))
                    }
                }
            } else key(origin) {
                val original = profiles.items.find { it.origin == origin }
                ProfileEditor(profiles, original, cancel = { editing = null }, apply = apply)
            }
        }
    }
}

@Composable
private fun ProfileEditor(profiles: HubProfiles, original: HubProfile?, cancel: () -> Unit,
                          apply: (HubProfiles) -> Unit) {
    var name by rememberSaveable { mutableStateOf(original?.name.orEmpty()) }
    var url by rememberSaveable { mutableStateOf(original?.origin.orEmpty()) }
    var removing by remember { mutableStateOf(false) }
    val origin = hubOrigin(url)
    val duplicate = origin != original?.origin && profiles.items.any { it.origin == origin }
    Text(stringResource(if (original == null) R.string.new_profile else R.string.edit_profile),
        fontWeight = FontWeight.Black, fontSize = 21.sp)
    OutlinedTextField(name, { name = it.take(64) }, Modifier.fillMaxWidth(), shape = round, singleLine = true,
        label = { Text(stringResource(R.string.profile_name)) })
    OutlinedTextField(url, { url = it }, Modifier.fillMaxWidth(), shape = round, singleLine = true,
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, autoCorrectEnabled = false),
        label = { Text(stringResource(R.string.hub_url)) },
        placeholder = { Text("https://hub.example.com") },
        isError = duplicate || (url.isNotBlank() && origin == null))
    val message = when {
        duplicate -> R.string.duplicate_hub
        url.isNotBlank() && origin == null -> R.string.invalid_origin
        original != null && origin != null && original.origin != origin -> R.string.change_origin
        else -> null
    }
    if (message != null) Text(stringResource(message), color = Red, fontSize = 13.sp)
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically) {
        TextButton(cancel) { Text(stringResource(R.string.cancel)) }
        Button({
            if (origin != null) apply(profiles.save(original?.origin, HubProfile(origin, name.trim())))
        }, Modifier.weight(1f).heightIn(min = 48.dp), enabled = origin != null && !duplicate, shape = round,
            border = stroke, colors = ButtonDefaults.buttonColors(containerColor = Sun, contentColor = Ink)) {
            Text(stringResource(if (original == null) R.string.use_profile else R.string.save_changes),
                fontWeight = FontWeight.Bold)
        }
    }
    if (original != null && (profiles.items.size > 1 || original.origin != OFFICIAL_HUB)) {
        TextButton({ removing = true }) {
            WireIcon(R.drawable.ic_trash2, tint = Red, size = 16)
            Text(stringResource(R.string.remove_profile), Modifier.padding(start = 6.dp), color = Red)
        }
        if (removing) Confirm(stringResource(R.string.remove_profile), original.origin + "\n\n" +
            stringResource(R.string.forget_profile), stringResource(R.string.remove), { removing = false }) {
            apply(profiles.remove(original.origin))
        }
    }
}

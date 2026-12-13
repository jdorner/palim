<script lang="ts">
import ScheduleList from "../components/triggers/ScheduleList.svelte";
import { route } from "../router";

/** The entry linked to by `/<page>/:ref` (e.g. from a workflow's trigger). */
const linkedRef = $derived((route.params as { ref?: string }).ref ?? null);
</script>

<ScheduleList {linkedRef} />

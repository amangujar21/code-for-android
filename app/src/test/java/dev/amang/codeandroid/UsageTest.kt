package dev.amang.codeandroid

import dev.amang.codeandroid.bridge.AntigravityUsage
import dev.amang.codeandroid.bridge.BridgeJson
import dev.amang.codeandroid.bridge.UsageBucket
import dev.amang.codeandroid.ui.chat.usageBucketLabel
import dev.amang.codeandroid.ui.chat.usageResetText
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class UsageTest {
    private val now = 1_800_000_000_000L
    private fun bucket(resetsInMs: Long?, remaining: Double = 0.5) =
        UsageBucket(window = "5h", remainingFraction = remaining, resetsAt = resetsInMs?.let { now + it })

    @Test
    fun `reset times count down like agy's own usage`() {
        assertEquals("Resets in 3h 59m", usageResetText(bucket((3 * 60 + 59) * 60_000L), now))
        assertEquals("Resets in 6d 22h", usageResetText(bucket(((6 * 24 + 22) * 60 + 5) * 60_000L), now))
        assertEquals("Resets in 1m", usageResetText(bucket(10_000), now))
        assertEquals("Resets now", usageResetText(bucket(-5_000), now))
    }

    @Test
    fun `an untouched limit has no reset time`() {
        assertEquals("Not used yet", usageResetText(bucket(null, remaining = 1.0), now))
        assertNull(usageResetText(bucket(null, remaining = 0.4), now))
    }

    @Test
    fun `limits are named by their window`() {
        assertEquals("Weekly limit", usageBucketLabel(UsageBucket(window = "weekly", name = "Weekly Limit Remaining")))
        assertEquals("5-hour limit", usageBucketLabel(UsageBucket(window = "5h")))
        assertEquals("Daily Limit", usageBucketLabel(UsageBucket(window = "1d", name = "Daily Limit Remaining")))
    }

    @Test
    fun `the bridge's answer decodes`() {
        val usage = BridgeJson.decodeFromString(
            AntigravityUsage.serializer(),
            """{"description":"d","groups":[{"name":"Gemini Models","description":"Models within this group: A","buckets":[
                {"id":"gemini-5h","name":"Five Hour Limit Remaining","description":"","window":"5h","remainingFraction":0.93,"resetsAt":1796680623000},
                {"id":"3p-weekly","name":"Weekly Limit Remaining","description":"","window":"weekly","remainingFraction":1,"resetsAt":null}]}],"credits":null}""",
        )
        assertEquals(0.93, usage.groups[0].buckets[0].remainingFraction, 0.0)
        assertEquals(1796680623000L, usage.groups[0].buckets[0].resetsAt)
        assertNull(usage.groups[0].buckets[1].resetsAt)
        assertNull(usage.credits)
    }
}

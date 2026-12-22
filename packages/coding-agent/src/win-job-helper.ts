/**
 * Managed helper compiled by Windows PowerShell's Add-Type for a guarded shell.
 *
 * The helper owns a Job Object, starts bash gated on stdin (so the job can be
 * assigned before bash forks anything), and reports a confirmed termination by
 * writing the marker file only after the job has no active processes. It never
 * sets KILL_ON_JOB_CLOSE: commands that finish normally must leave ordinary
 * background children alive exactly as an unguarded shell does.
 *
 * Keep this source compatible with the C# compiler bundled with .NET Framework
 * 4.x (C# 5).
 */
export const WIN_JOB_HELPER_SOURCE = String.raw`
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class LongWinJob
{
    [StructLayout(LayoutKind.Sequential)]
    private struct BasicAccounting
    {
        public long TotalUserTime;
        public long TotalKernelTime;
        public long ThisPeriodTotalUserTime;
        public long ThisPeriodTotalKernelTime;
        public uint TotalPageFaultCount;
        public uint TotalProcesses;
        public uint ActiveProcesses;
        public uint TotalTerminatedProcesses;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr CreateJobObject(IntPtr attributes, string name);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool TerminateJobObject(IntPtr job, uint exitCode);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool QueryInformationJobObject(IntPtr job, int infoClass, out BasicAccounting info, int length, IntPtr returnLength);

    private const int ConfirmWaitMs = 3500;
    private static IntPtr job;
    private static Process child;
    private static string statusPath;
    private static string readyPath;
    private static int terminationStarted;
    private static bool assigned;

    private static uint ActiveProcesses()
    {
        BasicAccounting info;
        if (!QueryInformationJobObject(job, 1, out info, Marshal.SizeOf(typeof(BasicAccounting)), IntPtr.Zero)) return uint.MaxValue;
        return info.ActiveProcesses;
    }

    private static void Terminate()
    {
        if (!assigned)
        {
            try { if (child != null && !child.HasExited) child.Kill(); } catch { }
            return;
        }
        bool ok = TerminateJobObject(job, 1);
        Stopwatch sw = Stopwatch.StartNew();
        uint active = ActiveProcesses();
        while (active != 0 && sw.ElapsedMilliseconds < ConfirmWaitMs)
        {
            Thread.Sleep(20);
            active = ActiveProcesses();
        }
        if (ok && active == 0)
        {
            try { File.WriteAllText(statusPath, "confirmed"); } catch { }
        }
    }

    private static string QuoteArg(string arg)
    {
        StringBuilder sb = new StringBuilder();
        sb.Append('"');
        int backslashes = 0;
        for (int i = 0; i < arg.Length; i++)
        {
            char c = arg[i];
            if (c == '\\') { backslashes++; }
            else if (c == '"')
            {
                sb.Append('\\', backslashes * 2 + 1);
                sb.Append('"');
                backslashes = 0;
            }
            else
            {
                if (backslashes > 0) { sb.Append('\\', backslashes); backslashes = 0; }
                sb.Append(c);
            }
        }
        if (backslashes > 0) sb.Append('\\', backslashes * 2);
        sb.Append('"');
        return sb.ToString();
    }

    public static int Run()
    {
        string bash = Environment.GetEnvironmentVariable("LONG_WIN_JOB_BASH");
        statusPath = Environment.GetEnvironmentVariable("LONG_WIN_JOB_STATUS");
        readyPath = Environment.GetEnvironmentVariable("LONG_WIN_JOB_READY");
        string command = Environment.GetEnvironmentVariable("LONG_WIN_JOB_COMMAND");
        if (String.IsNullOrEmpty(bash) || String.IsNullOrEmpty(statusPath) || String.IsNullOrEmpty(readyPath) || String.IsNullOrEmpty(command)) return 125;
        job = CreateJobObject(IntPtr.Zero, null);

        ProcessStartInfo psi = new ProcessStartInfo();
        psi.FileName = bash;
        psi.Arguments = "-c " + QuoteArg("IFS= read -r _ || exit 125; __long_command=$LONG_WIN_JOB_COMMAND; unset LONG_WIN_JOB_COMMAND LONG_WIN_JOB_SOURCE LONG_WIN_JOB_BASH LONG_WIN_JOB_STATUS; eval \"$__long_command\"");
        psi.UseShellExecute = false;
        psi.CreateNoWindow = true;
        psi.RedirectStandardInput = true;
        psi.RedirectStandardOutput = false;
        psi.RedirectStandardError = false;
        psi.WorkingDirectory = Environment.CurrentDirectory;
        child = Process.Start(psi);
        if (child == null) return 125;
        assigned = job != IntPtr.Zero && AssignProcessToJobObject(job, child.Handle);
        Thread reader = new Thread(delegate()
        {
            try
            {
                string line;
                while ((line = Console.ReadLine()) != null)
                {
                    if (line.Trim() == "terminate")
                    {
                        if (Interlocked.Exchange(ref terminationStarted, 1) == 0) Terminate();
                        break;
                    }
                }
            }
            catch { }
        });
        reader.IsBackground = true;
        reader.Start();
        try
        {
            child.StandardInput.WriteLine("go");
            child.StandardInput.Close();
        }
        catch { }
        // The command has been released through the gate. Only now does the
        // Node-side timeout clock start, so expensive PowerShell/Add-Type
        // bootstrap time is not charged to a short command deadline.
        try { File.WriteAllText(readyPath, "ready"); } catch { }
        child.WaitForExit();
        int code = child.ExitCode;
        if (Volatile.Read(ref terminationStarted) != 0) reader.Join(ConfirmWaitMs + 500);
        return code;
    }
}
`;

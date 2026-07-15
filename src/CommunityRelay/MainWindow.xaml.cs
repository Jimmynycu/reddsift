using System.Collections.ObjectModel;
using System.ComponentModel;
using System.Diagnostics;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;

namespace CommunityRelay;

public partial class MainWindow : Window
{
    private readonly ConfigService _configService;
    private readonly SecretStore _secretStore;
    private readonly StateStore _stateStore;
    private readonly LogService _logService;
    private AppConfig _config;
    private CancellationTokenSource? _relayCancellation;
    private Task? _relayTask;
    private CancellationTokenSource? _operationCancellation;
    private Task? _operationTask;
    private bool _operationBusy;
    private bool _closeAfterQuiescence;
    private bool _formReady;
    private bool _rulesDirty;
    private bool _sourcesDirty;
    private bool _connectionDirty;
    private string? _verifiedConnectionFingerprint;

    public MainWindow()
    {
        InitializeComponent();
        DataContext = this;
        _configService = new ConfigService();
        _logService = new LogService();
        _stateStore = CreateStateStoreWithRecovery();
        _stateStore.PurgeOlderThan(DateTimeOffset.UtcNow.AddHours(-48));
        _secretStore = CreateSecretStoreWithRecovery();
        _config = _configService.Load();
        PopulateForm(_config);
        _formReady = true;
        UpdateModeSummary();
        UpdateRuleSummary();
        UpdateSourceSummary();
        UpdateConnectionGuide();
        AddActivity(new RelayEvent(
            DateTimeOffset.Now,
            RelayEventLevel.Info,
            "Ready. Run the offline demo or use the Connection guide for approved API access."));
    }

    public ObservableCollection<ActivityItem> Activity { get; } = [];
    public ObservableCollection<string> SourceCommunities { get; } = [];
    public ObservableCollection<RulePreviewItem> RulePreviewResults { get; } = [];

    private static StateStore CreateStateStoreWithRecovery()
    {
        try
        {
            return new StateStore();
        }
        catch (InvalidOperationException exception)
        {
            var response = MessageBox.Show(
                $"The local relay state is unreadable. Delete it and start with an empty state?\n\n" +
                $"No Reddit action will occur.\n\n{LogService.Sanitize(exception.Message)}",
                "Recover relay state",
                MessageBoxButton.YesNo,
                MessageBoxImage.Warning);
            if (response != MessageBoxResult.Yes)
            {
                throw;
            }

            File.Delete(AppPaths.StateFile);
            return new StateStore();
        }
    }

    private static SecretStore CreateSecretStoreWithRecovery()
    {
        var store = new SecretStore();
        try
        {
            store.EnsureReadable();
            return store;
        }
        catch (InvalidOperationException exception)
        {
            var response = MessageBox.Show(
                $"The encrypted Reddit authorization store is unreadable for this Windows user. " +
                $"Remove it and continue? You will need to authorize again.\n\n" +
                LogService.Sanitize(exception.Message),
                "Recover authorization",
                MessageBoxButton.YesNo,
                MessageBoxImage.Warning);
            if (response != MessageBoxResult.Yes)
            {
                throw;
            }

            store.ResetAll();
            return store;
        }
    }

    private async void RunDemoButton_Click(object sender, RoutedEventArgs e)
    {
        var demoConfig = _config.Copy();
        demoConfig.DemoMode = true;
        demoConfig.DryRun = true;
        _configService.Save(demoConfig);
        _config = demoConfig;
        _formReady = false;
        DemoModeCheckBox.IsChecked = true;
        DryRunCheckBox.IsChecked = true;
        _formReady = true;
        _connectionDirty = !ConnectionFormMatchesConfig();
        UpdateConnectionDraftStatus();
        UpdateModeSummary();
        UpdateConnectionGuide();

        await RunOperationAsync("Running offline demo…", async cancellationToken =>
        {
            await using var client = new DemoRedditClient();
            var engine = CreateEngine(client);
            await engine.RunDemoSequenceAsync(cancellationToken);
        });
    }

    private async void RunOnceButton_Click(object sender, RoutedEventArgs e)
    {
        if (!EnsureSavedConfiguration(confirmLive: true))
        {
            return;
        }

        await RunOperationAsync("Polling once…", async cancellationToken =>
        {
            await using var client = CreateClient();
            if (!client.IsDemo)
            {
                await ValidateLiveDestinationAsync(client, cancellationToken);
            }
            var engine = CreateEngine(client);
            await engine.RunOnceAsync(cancellationToken);
        });
    }

    private async void TestOneButton_Click(object sender, RoutedEventArgs e)
    {
        if (!EnsureSavedConfiguration(confirmLive: false))
        {
            return;
        }

        var prompt = _config.DemoMode
            ? "Simulate exactly one native crosspost? No Reddit call will be made."
            : $"Create exactly one real native crosspost in r/{_config.DestinationSubreddit}?\n\n" +
              "This is a write action. It will use the newest eligible source post and cannot be undone by this dialog.";
        if (MessageBox.Show(
                prompt,
                "Confirm one crosspost",
                MessageBoxButton.YesNo,
                _config.DemoMode ? MessageBoxImage.Information : MessageBoxImage.Warning) != MessageBoxResult.Yes)
        {
            return;
        }

        await RunOperationAsync("Testing one crosspost…", async cancellationToken =>
        {
            await using var client = CreateClient();
            if (!client.IsDemo)
            {
                await ValidateLiveDestinationAsync(client, cancellationToken);
            }
            var engine = CreateEngine(client);
            await engine.TestOneAsync(cancellationToken);
        });
    }

    private void StartButton_Click(object sender, RoutedEventArgs e)
    {
        if (_relayTask is { IsCompleted: false } || !EnsureSavedConfiguration(confirmLive: true))
        {
            return;
        }

        _relayCancellation = new CancellationTokenSource();
        var cancellationToken = _relayCancellation.Token;
        SetRunningState(isRunning: true);
        SetStatus("Starting…", isError: false);

        _relayTask = Task.Run(async () =>
        {
            await using var client = CreateClient();
            if (!client.IsDemo)
            {
                await ValidateLiveDestinationAsync(client, cancellationToken);
            }
            var engine = CreateEngine(client);
            await engine.RunContinuousAsync(cancellationToken);
        }, cancellationToken);
        _ = ObserveRelayTaskAsync(_relayTask);
    }

    private void StopButton_Click(object sender, RoutedEventArgs e)
    {
        _relayCancellation?.Cancel();
        SetStatus("Stopping…", isError: false);
    }

    private async Task ObserveRelayTaskAsync(Task task)
    {
        try
        {
            await task;
        }
        catch (OperationCanceledException)
        {
            // Emergency stop is a normal path.
        }
        catch (Exception exception)
        {
            AddActivity(new RelayEvent(
                DateTimeOffset.Now,
                RelayEventLevel.Error,
                $"Continuous relay failed: {SafeMessage(exception)}"));
            SetStatus("Stopped with error", isError: true);
        }
        finally
        {
            _relayCancellation?.Dispose();
            _relayCancellation = null;
            SetRunningState(isRunning: false);
            if (StatusText.Text != "Stopped with error")
            {
                SetStatus("Stopped", isError: false);
            }
        }
    }

    private async void AuthorizeButton_Click(object sender, RoutedEventArgs e)
    {
        if (!SaveConnectionSettings(showConfirmation: false, forceLiveValidation: true))
        {
            return;
        }

        await RunOperationAsync("Waiting for browser authorization…", async cancellationToken =>
        {
            var oauth = new RedditOAuthService();
            await oauth.AuthorizeAsync(_config, _secretStore, cancellationToken);
            Dispatcher.Invoke(() =>
            {
                SecretStoredText.Text = "Authorization token stored with Windows DPAPI.";
                ClientSecretPasswordBox.Clear();
                UpdateConnectionGuide();
            });
            AddActivity(new RelayEvent(
                DateTimeOffset.Now,
                RelayEventLevel.Success,
                "OAuth authorization completed; the refresh token is DPAPI-encrypted."));
        });
    }

    private async void TestConnectionButton_Click(object sender, RoutedEventArgs e)
    {
        if (!SaveConnectionSettings(showConfirmation: true, forceLiveValidation: false))
        {
            return;
        }

        await RunOperationAsync("Testing connection…", async cancellationToken =>
        {
            await using var client = CreateClient();
            var identity = client.IsDemo
                ? await client.ValidateAsync("demo_animals", cancellationToken)
                : await ValidateLiveDestinationAsync(client, cancellationToken);
            if (!client.IsDemo)
            {
                _verifiedConnectionFingerprint = CreateConnectionFingerprint(_config);
            }
            Dispatcher.Invoke(UpdateConnectionGuide);
            AddActivity(new RelayEvent(
                DateTimeOffset.Now,
                RelayEventLevel.Success,
                client.IsDemo
                    ? "Offline demo connection is healthy."
                    : $"Connected as u/{identity.Username}; destination is {identity.DestinationKind}."));
        });
    }

    private void ClearAuthorizationButton_Click(object sender, RoutedEventArgs e)
    {
        if (MessageBox.Show(
                "Remove the encrypted Reddit refresh token for this Windows user?",
                "Clear authorization",
                MessageBoxButton.YesNo,
                MessageBoxImage.Question) != MessageBoxResult.Yes)
        {
            return;
        }
        _secretStore.ClearAuthorization();
        _verifiedConnectionFingerprint = null;
        SecretStoredText.Text = _secretStore.HasClientSecret
            ? "Client secret is DPAPI-encrypted; no authorization token is stored."
            : "No client secret or authorization token is stored.";
        AddActivity(new RelayEvent(
            DateTimeOffset.Now,
            RelayEventLevel.Info,
            "Encrypted Reddit authorization token removed."));
        UpdateConnectionGuide();
    }

    private void SaveButton_Click(object sender, RoutedEventArgs e)
    {
        if (SaveConnectionSettings(showConfirmation: true, forceLiveValidation: false))
        {
            AddActivity(new RelayEvent(
                DateTimeOffset.Now,
                RelayEventLevel.Success,
                "Connection settings saved. No Reddit post was created."));
            SetStatus(_config.DemoMode ? "Demo ready" : _config.DryRun ? "Dry run ready" : "Live ready", false);
        }
    }

    private bool SaveConnectionSettings(bool showConfirmation, bool forceLiveValidation)
    {
        var candidate = _config.Copy();
        candidate.ClientId = ClientIdTextBox.Text;
        candidate.ContactUsername = ContactUsernameTextBox.Text;
        candidate.DestinationSubreddit = DestinationTextBox.Text;
        candidate.DemoMode = DemoModeCheckBox.IsChecked == true;
        candidate.DryRun = DryRunCheckBox.IsChecked == true;
        candidate.ApiApprovalConfirmed = ApiApprovalCheckBox.IsChecked == true;
        candidate.PrivateDestinationConfirmed = PrivateDestinationCheckBox.IsChecked == true;
        candidate.ModeratorConfirmed = ModeratorCheckBox.IsChecked == true;
        candidate.Normalize();

        var errors = candidate.Validate(
            requireLiveFields: forceLiveValidation || !candidate.DemoMode);
        if (errors.Count > 0)
        {
            ShowValidationErrors(errors);
            return false;
        }

        if (showConfirmation && !candidate.DemoMode && !candidate.DryRun)
        {
            var response = MessageBox.Show(
                $"Enable live writes to r/{candidate.DestinationSubreddit}?\n\n" +
                $"The app may create up to {candidate.MaxForwardsPerHour} native crossposts per hour " +
                $"and {candidate.MaxForwardsPerDay} per day. It sends the title required for a native crosspost, but never downloads or re-uploads the source body or media.",
                "Confirm live mode",
                MessageBoxButton.YesNo,
                MessageBoxImage.Warning);
            if (response != MessageBoxResult.Yes)
            {
                _formReady = false;
                DryRunCheckBox.IsChecked = true;
                _formReady = true;
                return false;
            }
        }

        _configService.Save(candidate);
        SaveEnteredClientSecret();
        var fingerprintChanged = !string.Equals(
            CreateConnectionFingerprint(_config),
            CreateConnectionFingerprint(candidate),
            StringComparison.Ordinal);
        _config = candidate;
        if (fingerprintChanged)
        {
            _verifiedConnectionFingerprint = null;
        }
        _connectionDirty = false;
        ConnectionDraftStatusText.Text = "All connection changes are saved";
        ConnectionDraftStatusText.Foreground = (Brush)FindResource("MutedBrush");
        UpdateModeSummary();
        UpdateConnectionGuide();
        return true;
    }

    private void PopulateForm(AppConfig config)
    {
        var rules = PostSurvivalRules.FromConfig(config).Normalize();
        ClientIdTextBox.Text = config.ClientId;
        ContactUsernameTextBox.Text = config.ContactUsername;
        DestinationTextBox.Text = config.DestinationSubreddit;
        SourceCommunities.Clear();
        foreach (var source in config.Sources)
        {
            SourceCommunities.Add(source);
        }
        IncludeKeywordsTextBox.Text = string.Join(", ", rules.IncludeKeywords);
        ExcludeKeywordsTextBox.Text = string.Join(", ", rules.ExcludeKeywords);
        PollIntervalTextBox.Text = config.PollIntervalSeconds.ToString();
        ScanLimitTextBox.Text = config.ScanLimitPerSource.ToString();
        HourlyCapTextBox.Text = config.MaxForwardsPerHour.ToString();
        DailyCapTextBox.Text = config.MaxForwardsPerDay.ToString();
        DemoModeCheckBox.IsChecked = config.DemoMode;
        DryRunCheckBox.IsChecked = config.DryRun;
        AllowNsfwCheckBox.IsChecked = rules.AllowNsfw;
        SkipStickiedCheckBox.IsChecked = rules.SkipStickied;
        SkipSpoilersCheckBox.IsChecked = rules.SkipSpoilers;
        IncludeKeywordsToggle.IsChecked = rules.IncludeKeywordsEnabled;
        ExcludeKeywordsToggle.IsChecked = rules.ExcludeKeywordsEnabled;
        MaximumPostAgeToggle.IsChecked = rules.MaximumPostAgeEnabled;
        MaximumPostAgeTextBox.Text = rules.MaximumPostAgeHours.ToString();
        LlmJudgeDescriptionTextBox.Text = rules.LlmJudgeDescription;
        ApiApprovalCheckBox.IsChecked = config.ApiApprovalConfirmed;
        PrivateDestinationCheckBox.IsChecked = config.PrivateDestinationConfirmed;
        ModeratorCheckBox.IsChecked = config.ModeratorConfirmed;
        SecretStoredText.Text = _secretStore.HasRefreshToken
            ? "Authorization token is DPAPI-encrypted for this Windows user."
            : _secretStore.HasClientSecret
                ? "Client secret is DPAPI-encrypted; no authorization token is stored."
                : "No client secret or authorization token is stored.";
    }

    private void NavigationList_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (MainTabs is not null && NavigationList.SelectedIndex >= 0)
        {
            MainTabs.SelectedIndex = NavigationList.SelectedIndex;
        }
    }

    private void NavigateTo(int index)
    {
        MainTabs.SelectedIndex = index;
        NavigationList.SelectedIndex = index;
    }

    private void RuleForm_Changed(object sender, RoutedEventArgs e) => MarkRulesDirty();

    private void RuleText_Changed(object sender, TextChangedEventArgs e) => MarkRulesDirty();

    private void MarkRulesDirty()
    {
        if (!_formReady)
        {
            return;
        }
        _rulesDirty = true;
        RulesDraftStatusText.Text = "Unsaved rule changes";
        RulesDraftStatusText.Foreground = (Brush)FindResource("WarningBrush");
        UpdateRuleSummary();
    }

    private void SaveRulesButton_Click(object sender, RoutedEventArgs e)
    {
        if (!TryReadRuleDraft(showErrors: true, out var rules))
        {
            return;
        }

        var candidate = _config.Copy();
        try
        {
            candidate.PollIntervalSeconds = ParseInteger(PollIntervalTextBox.Text, "Check interval");
            candidate.ScanLimitPerSource = ParseInteger(ScanLimitTextBox.Text, "Posts scanned per source");
            candidate.MaxForwardsPerHour = ParseInteger(HourlyCapTextBox.Text, "Hourly cap");
            candidate.MaxForwardsPerDay = ParseInteger(DailyCapTextBox.Text, "Daily cap");
        }
        catch (FormatException exception)
        {
            MessageBox.Show(exception.Message, "Check safety limits", MessageBoxButton.OK, MessageBoxImage.Warning);
            return;
        }

        var errors = ValidateSafetyLimits(candidate).ToList();
        rules.ApplyTo(candidate);
        errors.AddRange(candidate.Validate(requireLiveFields: false));
        errors = errors.Distinct(StringComparer.Ordinal).ToList();
        if (errors.Count > 0)
        {
            ShowValidationErrors(errors);
            return;
        }

        if (!ConfirmLiveConfigurationChange("survival rules"))
        {
            return;
        }

        _configService.Save(candidate);
        _config = candidate.Normalize();
        _rulesDirty = false;
        RulesDraftStatusText.Text = "Rules submitted locally • hosted connection pending";
        RulesDraftStatusText.Foreground = (Brush)FindResource("SuccessBrush");
        UpdateRuleSummary();
        UpdateModeSummary();
        AddActivity(new RelayEvent(
            DateTimeOffset.Now,
            RelayEventLevel.Success,
            "Post survival rules saved locally. No Reddit or OpenAI request was made."));
        SetStatus("Rules saved locally", isError: false);
    }

    private void PreviewRulesButton_Click(object sender, RoutedEventArgs e)
    {
        if (!TryReadRuleDraft(showErrors: true, out var rules))
        {
            return;
        }

        var now = DateTimeOffset.UtcNow;
        var samples = new[]
        {
            new RulePreviewCandidate("Fresh rescue post", "Friendly animal rescue update", now.AddHours(-1)),
            new RulePreviewCandidate("Pinned discussion", "Weekly animal discussion", now.AddHours(-1), IsStickied: true),
            new RulePreviewCandidate("Spoiler post", "Animal movie ending and reaction", now.AddHours(-2), IsSpoiler: true),
            new RulePreviewCandidate("Mature post", "Animal care question", now.AddHours(-1), IsNsfw: true),
            new RulePreviewCandidate("Old post", "Helpful animal guide", now.AddHours(-49))
        };
        RulePreviewResults.Clear();
        foreach (var sample in samples)
        {
            var decision = PostSurvivalEvaluator.Evaluate(rules, sample, now);
            RulePreviewResults.Add(new RulePreviewItem(
                sample.Label,
                decision.Survives ? "PASS" : "REJECT",
                decision.Explanation));
        }
        RulePreviewCard.Visibility = Visibility.Visible;
    }

    private bool TryReadRuleDraft(bool showErrors, out PostSurvivalRules rules)
    {
        var savedRules = PostSurvivalRules.FromConfig(_config);
        var maxAge = savedRules.MaximumPostAgeHours;
        if (MaximumPostAgeToggle.IsChecked == true ||
            int.TryParse(MaximumPostAgeTextBox.Text.Trim(), out _))
        {
            try
            {
                maxAge = ParseInteger(MaximumPostAgeTextBox.Text, "Maximum post age");
            }
            catch (FormatException exception)
            {
                if (showErrors)
                {
                    MessageBox.Show(exception.Message, "Check rules", MessageBoxButton.OK, MessageBoxImage.Warning);
                }
                rules = savedRules;
                return false;
            }
        }

        rules = new PostSurvivalRules
        {
            AllowNsfw = AllowNsfwCheckBox.IsChecked == true,
            SkipStickied = SkipStickiedCheckBox.IsChecked == true,
            SkipSpoilers = SkipSpoilersCheckBox.IsChecked == true,
            IncludeKeywordsEnabled = IncludeKeywordsToggle.IsChecked == true,
            ExcludeKeywordsEnabled = ExcludeKeywordsToggle.IsChecked == true,
            MaximumPostAgeEnabled = MaximumPostAgeToggle.IsChecked == true,
            MaximumPostAgeHours = maxAge,
            IncludeKeywords = SplitValues(IncludeKeywordsTextBox.Text, allowComma: true),
            ExcludeKeywords = SplitValues(ExcludeKeywordsTextBox.Text, allowComma: true),
            LlmJudgeDescription = LlmJudgeDescriptionTextBox.Text
        }.Normalize();

        var errors = rules.Validate();
        if (errors.Count > 0)
        {
            if (showErrors)
            {
                ShowValidationErrors(errors);
            }
            return false;
        }
        return true;
    }

    private void UpdateRuleSummary()
    {
        if (!TryReadRuleDraft(showErrors: false, out var rules))
        {
            RulesSummaryText.Text = "Finish the highlighted rule details to see a complete summary.";
            return;
        }
        RulesSummaryText.Text = string.Join(
            Environment.NewLine,
            rules.DescribeActiveRules().Select(description => $"• {description}"));
    }

    private static IReadOnlyList<string> ValidateSafetyLimits(AppConfig candidate)
    {
        var errors = new List<string>();
        if (candidate.PollIntervalSeconds is < 30 or > 3600)
        {
            errors.Add("Check interval must be between 30 and 3,600 seconds.");
        }
        if (candidate.ScanLimitPerSource is < 1 or > 100)
        {
            errors.Add("Posts scanned per source must be between 1 and 100.");
        }
        if (candidate.MaxForwardsPerHour is < 1 or > 30)
        {
            errors.Add("Hourly cap must be between 1 and 30.");
        }
        if (candidate.MaxForwardsPerDay is < 1 or > 100)
        {
            errors.Add("Daily cap must be between 1 and 100.");
        }
        if (candidate.MaxForwardsPerDay < candidate.MaxForwardsPerHour)
        {
            errors.Add("The daily forwarding cap cannot be lower than the hourly cap.");
        }
        return errors;
    }

    private void AddSourceButton_Click(object sender, RoutedEventArgs e)
    {
        var source = SubredditNames.Normalize(AddSourceTextBox.Text);
        if (!SubredditNames.IsValid(source))
        {
            MessageBox.Show("Enter a valid subreddit name, such as cats or r/cats.", "Add source", MessageBoxButton.OK, MessageBoxImage.Information);
            return;
        }
        if (string.Equals(
                source,
                SubredditNames.Normalize(DestinationTextBox.Text),
                StringComparison.OrdinalIgnoreCase))
        {
            MessageBox.Show("The destination cannot also be a source.", "Add source", MessageBoxButton.OK, MessageBoxImage.Warning);
            return;
        }
        if (SourceCommunities.Any(value => string.Equals(value, source, StringComparison.OrdinalIgnoreCase)))
        {
            MessageBox.Show($"r/{source} is already selected.", "Add source", MessageBoxButton.OK, MessageBoxImage.Information);
            return;
        }
        if (SourceCommunities.Count >= AppConfig.MaximumPocSources)
        {
            MessageBox.Show($"This POC is limited to {AppConfig.MaximumPocSources} sources.", "Add source", MessageBoxButton.OK, MessageBoxImage.Warning);
            return;
        }
        SourceCommunities.Add(source);
        AddSourceTextBox.Clear();
        MarkSourcesDirty();
    }

    private void RemoveSourceButton_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not Button { Tag: string source })
        {
            return;
        }
        if (SourceCommunities.Count == 1)
        {
            MessageBox.Show("Keep at least one source community.", "Remove source", MessageBoxButton.OK, MessageBoxImage.Information);
            return;
        }
        SourceCommunities.Remove(source);
        MarkSourcesDirty();
    }

    private void MarkSourcesDirty()
    {
        _sourcesDirty = true;
        SourceDraftStatusText.Text = "Unsaved source changes";
        SourceDraftStatusText.Foreground = (Brush)FindResource("WarningBrush");
        UpdateSourceSummary();
    }

    private void SaveSourcesButton_Click(object sender, RoutedEventArgs e)
    {
        var candidate = _config.Copy();
        candidate.Sources = [.. SourceCommunities];
        candidate.Normalize();
        var errors = candidate.Validate(requireLiveFields: false);
        if (errors.Count > 0)
        {
            ShowValidationErrors(errors);
            return;
        }
        if (!ConfirmLiveConfigurationChange("source communities"))
        {
            return;
        }
        _configService.Save(candidate);
        _config = candidate;
        _sourcesDirty = false;
        SourceDraftStatusText.Text = "Sources saved locally • hosted connection pending";
        SourceDraftStatusText.Foreground = (Brush)FindResource("SuccessBrush");
        UpdateSourceSummary();
        UpdateModeSummary();
        AddActivity(new RelayEvent(
            DateTimeOffset.Now,
            RelayEventLevel.Success,
            "Source communities saved locally. No Reddit request was made."));
    }

    private void UpdateSourceSummary()
    {
        var count = SourceCommunities.Count;
        SourceCountText.Text = $"{count} selected";
    }

    private void ConnectionForm_Changed(object sender, RoutedEventArgs e) => MarkConnectionDirty();

    private void ConnectionText_Changed(object sender, TextChangedEventArgs e) => MarkConnectionDirty();

    private void MarkConnectionDirty()
    {
        if (!_formReady)
        {
            return;
        }
        _connectionDirty = !ConnectionFormMatchesConfig();
        if (_connectionDirty)
        {
            _verifiedConnectionFingerprint = null;
        }
        UpdateConnectionDraftStatus();
        UpdateConnectionGuide();
    }

    private bool ConnectionFormMatchesConfig() =>
        string.Equals(
            (ClientIdTextBox.Text ?? string.Empty).Trim(),
            _config.ClientId,
            StringComparison.Ordinal) &&
        string.Equals(
            SubredditNames.NormalizeUsername(ContactUsernameTextBox.Text),
            _config.ContactUsername,
            StringComparison.OrdinalIgnoreCase) &&
        string.Equals(
            SubredditNames.Normalize(DestinationTextBox.Text),
            _config.DestinationSubreddit,
            StringComparison.OrdinalIgnoreCase) &&
        DemoModeCheckBox.IsChecked == _config.DemoMode &&
        DryRunCheckBox.IsChecked == _config.DryRun &&
        ApiApprovalCheckBox.IsChecked == _config.ApiApprovalConfirmed &&
        PrivateDestinationCheckBox.IsChecked == _config.PrivateDestinationConfirmed &&
        ModeratorCheckBox.IsChecked == _config.ModeratorConfirmed;

    private void UpdateConnectionDraftStatus()
    {
        ConnectionDraftStatusText.Text = _connectionDirty
            ? "Unsaved connection changes"
            : "All connection changes are saved";
        ConnectionDraftStatusText.Foreground = (Brush)FindResource(
            _connectionDirty ? "WarningBrush" : "MutedBrush");
    }

    private void UpdateConnectionGuide()
    {
        if (DestinationTextBox is null)
        {
            return;
        }
        var draft = _config.Copy();
        draft.ClientId = ClientIdTextBox.Text;
        draft.ContactUsername = ContactUsernameTextBox.Text;
        draft.DestinationSubreddit = DestinationTextBox.Text;
        draft.ApiApprovalConfirmed = ApiApprovalCheckBox.IsChecked == true;
        draft.Normalize();
        var testPassed = string.Equals(
            _verifiedConnectionFingerprint,
            CreateConnectionFingerprint(draft),
            StringComparison.Ordinal);
        var progress = ConnectionGuideEvaluator.Evaluate(
            draft,
            _secretStore.HasRefreshToken,
            testPassed);
        SetGuideStatus(GuideApprovalStatusText, progress.ApprovalReady);
        SetGuideStatus(GuideDestinationStatusText, progress.DestinationReady);
        SetGuideStatus(GuideOAuthStatusText, progress.OAuthDetailsReady);
        SetGuideStatus(GuideAuthorizationStatusText, progress.AuthorizationReady);
        SetGuideStatus(GuideConnectionStatusText, progress.ConnectionTestReady);
    }

    private void SetGuideStatus(TextBlock textBlock, bool complete)
    {
        textBlock.Text = complete ? "DONE" : "TO DO";
        textBlock.Foreground = (Brush)FindResource(complete ? "SuccessBrush" : "WarningBrush");
    }

    private bool EnsureSavedConfiguration(bool confirmLive = true)
    {
        if (_rulesDirty || _sourcesDirty || _connectionDirty)
        {
            var page = _rulesDirty ? "Rules" : _sourcesDirty ? "Sources" : "Connection";
            NavigateTo(_rulesDirty ? 2 : _sourcesDirty ? 1 : 4);
            MessageBox.Show(
                $"Save the changes on {page} before running the relay.",
                "Unsaved changes",
                MessageBoxButton.OK,
                MessageBoxImage.Information);
            return false;
        }

        var errors = _config.Validate(requireLiveFields: !_config.DemoMode);
        if (errors.Count > 0)
        {
            ShowValidationErrors(errors);
            return false;
        }
        if (confirmLive && !_config.DemoMode && !_config.DryRun)
        {
            return MessageBox.Show(
                $"Continue with live native crossposts to r/{_config.DestinationSubreddit} using the last saved rules?",
                "Confirm live relay",
                MessageBoxButton.YesNo,
                MessageBoxImage.Warning) == MessageBoxResult.Yes;
        }
        return true;
    }

    private bool ConfirmLiveConfigurationChange(string label)
    {
        if (_config.DemoMode || _config.DryRun)
        {
            return true;
        }
        return MessageBox.Show(
            $"Save these {label} for the active live relay? They will affect the next polling cycle.",
            "Confirm live configuration change",
            MessageBoxButton.YesNo,
            MessageBoxImage.Warning) == MessageBoxResult.Yes;
    }

    private static string CreateConnectionFingerprint(AppConfig config) => string.Join(
        "|",
        SubredditNames.Normalize(config.DestinationSubreddit).ToLowerInvariant(),
        (config.ClientId ?? string.Empty).Trim(),
        SubredditNames.NormalizeUsername(config.ContactUsername).ToLowerInvariant());

    private void SaveEnteredClientSecret()
    {
        if (ClientSecretPasswordBox.SecurePassword.Length == 0)
        {
            return;
        }
        _secretStore.SetClientSecret(ClientSecretPasswordBox.Password);
        ClientSecretPasswordBox.Clear();
        SecretStoredText.Text = _secretStore.HasRefreshToken
            ? "Client secret and authorization token are DPAPI-encrypted."
            : "Client secret is DPAPI-encrypted; no authorization token is stored.";
    }

    private IRedditClient CreateClient() =>
        _config.DemoMode
            ? new DemoRedditClient()
            : new RedditApiClient(_config, _secretStore);

    private RelayEngine CreateEngine(IRedditClient client)
    {
        var engine = new RelayEngine(_config, client, _stateStore, _logService);
        engine.EventPublished += (_, relayEvent) => AddActivity(relayEvent);
        return engine;
    }

    private async Task<IdentityResult> ValidateLiveDestinationAsync(
        IRedditClient client,
        CancellationToken cancellationToken)
    {
        EnsureLiveApiPauseExpired();
        IdentityResult identity;
        try
        {
            identity = await client.ValidateAsync(_config.DestinationSubreddit, cancellationToken);
            if (client.RateLimits is { Remaining: <= 1 } limits)
            {
                var resetAfter = limits.ResetAfter is { } reported && reported > TimeSpan.Zero
                    ? reported
                    : TimeSpan.FromMinutes(1);
                PersistLiveApiPause(resetAfter);
                throw new RedditRateLimitException(resetAfter);
            }
        }
        catch (RedditRateLimitException rateLimit)
        {
            PersistLiveApiPause(rateLimit.RetryAfter);
            throw;
        }
        if (!identity.ModeratesDestination)
        {
            throw new RedditPermissionException(
                $"u/{identity.Username} does not moderate r/{_config.DestinationSubreddit}.");
        }
        if (!identity.IsSubscribedToDestination)
        {
            throw new RedditPermissionException(
                $"u/{identity.Username} must join r/{_config.DestinationSubreddit} before crossposting.");
        }
        if (!identity.DestinationKind.Equals("private", StringComparison.OrdinalIgnoreCase) &&
            !identity.DestinationKind.Equals("restricted", StringComparison.OrdinalIgnoreCase))
        {
            throw new RedditPermissionException(
                "The POC destination must be private or restricted. Change its community type first.");
        }
        return identity;
    }

    private void EnsureLiveApiPauseExpired()
    {
        var now = DateTimeOffset.UtcNow;
        if (_stateStore.GetApiNotBefore(isDemo: false) is { } notBefore && notBefore > now)
        {
            throw new InvalidOperationException(
                $"Reddit requested an API pause. Try again after {notBefore.ToLocalTime():yyyy-MM-dd HH:mm:ss zzz}.");
        }
    }

    private void PersistLiveApiPause(TimeSpan retryAfter)
    {
        var safeDelay = retryAfter <= TimeSpan.Zero ? TimeSpan.FromMinutes(1) : retryAfter;
        _stateStore.ExtendApiPause(isDemo: false, DateTimeOffset.UtcNow.Add(safeDelay));
    }

    private async Task RunOperationAsync(
        string status,
        Func<CancellationToken, Task> operation)
    {
        if (_operationBusy || _relayTask is { IsCompleted: false })
        {
            MessageBox.Show("Stop the current operation first.", "Busy", MessageBoxButton.OK, MessageBoxImage.Information);
            return;
        }

        _operationBusy = true;
        SetOperationButtonsEnabled(false);
        SetStatus(status, isError: false);
        _operationCancellation = new CancellationTokenSource(TimeSpan.FromMinutes(6));
        try
        {
            _operationTask = operation(_operationCancellation.Token);
            await _operationTask;
            SetStatus(_config.DemoMode ? "Demo ready" : _config.DryRun ? "Dry run ready" : "Live ready", false);
        }
        catch (OperationCanceledException)
        {
            SetStatus("Operation cancelled", isError: true);
        }
        catch (Exception exception)
        {
            var message = SafeMessage(exception);
            AddActivity(new RelayEvent(DateTimeOffset.Now, RelayEventLevel.Error, message));
            SetStatus("Action failed", isError: true);
            MessageBox.Show(message, "Community Relay", MessageBoxButton.OK, MessageBoxImage.Error);
        }
        finally
        {
            _operationTask = null;
            _operationCancellation.Dispose();
            _operationCancellation = null;
            _operationBusy = false;
            SetOperationButtonsEnabled(true);
        }
    }

    private void AddActivity(RelayEvent relayEvent)
    {
        if (!Dispatcher.CheckAccess())
        {
            Dispatcher.BeginInvoke(() => AddActivity(relayEvent));
            return;
        }
        Activity.Insert(0, new ActivityItem(relayEvent));
        while (Activity.Count > 500)
        {
            Activity.RemoveAt(Activity.Count - 1);
        }
        if (relayEvent.Level == RelayEventLevel.Error)
        {
            SetStatus("Attention required", isError: true);
        }
        else if (_relayTask is { IsCompleted: false })
        {
            SetStatus(_config.DryRun || _config.DemoMode ? "Running safely" : "Running live", false);
        }
    }

    private void UpdateModeSummary()
    {
        var sources = _config.Sources.Count == 0
            ? "no sources"
            : string.Join(", ", _config.Sources.Select(source => $"r/{source}"));
        ModeSummaryText.Text = _config.DemoMode
            ? $"Mode: offline demo • Sources: {sources} • Reddit writes: none"
            : _config.DryRun
                ? $"Mode: approved API dry run • Sources: {sources} • Reddit writes: none"
                : $"Mode: LIVE native crossposts • Sources: {sources} • Caps: {_config.MaxForwardsPerHour}/hour, {_config.MaxForwardsPerDay}/day";
        var destination = SubredditNames.IsValid(_config.DestinationSubreddit)
            ? $"r/{_config.DestinationSubreddit}"
            : "Not selected";
        TopDestinationText.Text = destination == "Not selected"
            ? "Destination not selected"
            : $"Destination: {destination}";
        OverviewDestinationText.Text = destination;
        DestinationSourceSummaryText.Text = destination;
        OverviewSourceCountText.Text = $"{_config.Sources.Count} {(_config.Sources.Count == 1 ? "community" : "communities")}";
        OverviewDailyCapText.Text = $"{_config.MaxForwardsPerDay} posts";
    }

    private void SetRunningState(bool isRunning)
    {
        if (!Dispatcher.CheckAccess())
        {
            Dispatcher.Invoke(() => SetRunningState(isRunning));
            return;
        }
        StartButton.IsEnabled = !isRunning;
        OverviewRelayStateText.Text = isRunning ? "Relay is running" : "Relay is stopped";
        StopButton.IsEnabled = isRunning;
        GlobalStopButton.IsEnabled = isRunning;
        RunDemoButton.IsEnabled = !isRunning;
        RunOnceButton.IsEnabled = !isRunning;
        TestOneButton.IsEnabled = !isRunning;
        SaveButton.IsEnabled = !isRunning;
        SaveRulesButton.IsEnabled = !isRunning;
        SaveSourcesButton.IsEnabled = !isRunning;
        AuthorizeButton.IsEnabled = !isRunning;
        TestConnectionButton.IsEnabled = !isRunning;
    }

    private void SetOperationButtonsEnabled(bool enabled)
    {
        RunDemoButton.IsEnabled = enabled;
        RunOnceButton.IsEnabled = enabled;
        TestOneButton.IsEnabled = enabled;
        StartButton.IsEnabled = enabled;
        SaveButton.IsEnabled = enabled;
        SaveRulesButton.IsEnabled = enabled;
        SaveSourcesButton.IsEnabled = enabled;
        AuthorizeButton.IsEnabled = enabled;
        TestConnectionButton.IsEnabled = enabled;
    }

    private void SetStatus(string status, bool isError)
    {
        if (!Dispatcher.CheckAccess())
        {
            Dispatcher.BeginInvoke(() => SetStatus(status, isError));
            return;
        }
        StatusText.Text = status;
        StatusText.Foreground = (Brush)FindResource(isError ? "DangerBrush" : "AccentBrush");
    }

    private static List<string> SplitValues(string value, bool allowComma)
    {
        var separators = allowComma ? new[] { '\r', '\n', ',' } : new[] { '\r', '\n' };
        return value.Split(separators, StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .ToList();
    }

    private static int ParseInteger(string value, string label) =>
        int.TryParse(value.Trim(), out var result)
            ? result
            : throw new FormatException($"{label} must be a whole number.");

    private static string SafeMessage(Exception exception) =>
        LogService.Sanitize(exception.Message);

    private static void ShowValidationErrors(IReadOnlyList<string> errors) =>
        MessageBox.Show(
            string.Join(Environment.NewLine, errors.Select(error => $"• {error}")),
            "Check setup",
            MessageBoxButton.OK,
            MessageBoxImage.Warning);

    private static void OpenUrl(string url)
    {
        if (!OfficialRedditLinks.TryParse(url, out var parsed))
        {
            MessageBox.Show(
                "Community Relay blocked a non-Reddit or non-HTTPS link.",
                "Link blocked",
                MessageBoxButton.OK,
                MessageBoxImage.Warning);
            return;
        }
        Process.Start(new ProcessStartInfo(parsed.AbsoluteUri) { UseShellExecute = true });
    }

    private void OpenDataButton_Click(object sender, RoutedEventArgs e)
    {
        AppPaths.EnsureDirectories();
        Process.Start(new ProcessStartInfo("explorer.exe", AppPaths.Root) { UseShellExecute = true });
    }

    private void OpenSetupGuideButton_Click(object sender, RoutedEventArgs e) => NavigateTo(4);
    private void BackToDashboardButton_Click(object sender, RoutedEventArgs e) => NavigateTo(0);
    private void GoToConnectionButton_Click(object sender, RoutedEventArgs e) => NavigateTo(4);
    private void RequestApiAccessButton_Click(object sender, RoutedEventArgs e) =>
        OpenUrl("https://support.reddithelp.com/hc/en-us/requests/new?tf_42139884615700=api_request_type_developer_clone&ticket_form_id=14868593862164");
    private void OAuthAppsButton_Click(object sender, RoutedEventArgs e) => OpenUrl("https://www.reddit.com/prefs/apps");
    private void CreateCommunityButton_Click(object sender, RoutedEventArgs e) => OpenUrl("https://www.reddit.com/subreddits/create");
    private void ResponsiblePolicyButton_Click(object sender, RoutedEventArgs e) =>
        OpenUrl("https://support.reddithelp.com/hc/en-us/articles/42728983564564-Responsible-Builder-Policy");
    private void DataApiRulesButton_Click(object sender, RoutedEventArgs e) =>
        OpenUrl("https://support.reddithelp.com/hc/en-us/articles/16160319875092-Reddit-Data-API-Wiki");
    private void DevvitDocsButton_Click(object sender, RoutedEventArgs e) => OpenUrl("https://developers.reddit.com/docs/");

    private void CommunitySettingsButton_Click(object sender, RoutedEventArgs e)
    {
        var destination = SubredditNames.Normalize(DestinationTextBox.Text);
        OpenUrl(SubredditNames.IsValid(destination)
            ? $"https://www.reddit.com/mod/{destination}/settings/general"
            : "https://www.reddit.com/subreddits/create");
    }

    private void OpenDestinationButton_Click(object sender, RoutedEventArgs e)
    {
        var destination = SubredditNames.Normalize(_config.DestinationSubreddit);
        if (!SubredditNames.IsValid(destination))
        {
            MessageBox.Show("Save a destination in the Connection guide first.", "Destination", MessageBoxButton.OK, MessageBoxImage.Information);
            return;
        }
        OpenUrl($"https://www.reddit.com/r/{destination}/new");
    }

    private void ActivityGrid_MouseDoubleClick(object sender, MouseButtonEventArgs e)
    {
        if (ActivityGrid.SelectedItem is not ActivityItem item)
        {
            return;
        }
        var url = item.DestinationUrl ?? item.SourceUrl;
        if (!string.IsNullOrWhiteSpace(url))
        {
            OpenUrl(url);
        }
    }

    private async void Window_Closing(object? sender, CancelEventArgs e)
    {
        if (_closeAfterQuiescence)
        {
            return;
        }

        if (_rulesDirty || _sourcesDirty || _connectionDirty)
        {
            var response = MessageBox.Show(
                "Close Community Relay and discard the unsaved changes?",
                "Unsaved changes",
                MessageBoxButton.YesNo,
                MessageBoxImage.Warning);
            if (response != MessageBoxResult.Yes)
            {
                e.Cancel = true;
                NavigateTo(_rulesDirty ? 2 : _sourcesDirty ? 1 : 4);
                return;
            }
        }

        var activeTasks = new[] { _relayTask, _operationTask }
            .Where(task => task is { IsCompleted: false })
            .Cast<Task>()
            .ToArray();
        if (activeTasks.Length == 0)
        {
            return;
        }

        e.Cancel = true;
        _relayCancellation?.Cancel();
        _operationCancellation?.Cancel();
        SetStatus("Stopping safely…", isError: false);
        try
        {
            await Task.WhenAll(activeTasks);
        }
        catch
        {
            // The operation handlers already surface safe, sanitized errors.
        }

        _closeAfterQuiescence = true;
        Close();
    }
}

public sealed class ActivityItem
{
    public ActivityItem(RelayEvent relayEvent)
    {
        Time = relayEvent.Timestamp.ToLocalTime().ToString("yyyy-MM-dd HH:mm:ss");
        Level = relayEvent.Level.ToString();
        Message = relayEvent.Message;
        SourceUrl = relayEvent.SourceUrl;
        DestinationUrl = relayEvent.DestinationUrl;
    }

    public string Time { get; }
    public string Level { get; }
    public string Message { get; }
    public string? SourceUrl { get; }
    public string? DestinationUrl { get; }
}

public sealed class RulePreviewItem
{
    public RulePreviewItem(string label, string outcome, string explanation)
    {
        Label = label;
        Outcome = outcome;
        Explanation = explanation;
    }

    public string Label { get; }
    public string Outcome { get; }
    public string Explanation { get; }
}

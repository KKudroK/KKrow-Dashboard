package main

import (
	"bufio"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
)

const (
	image        = "ghcr.io/kkudrok/kkudrok-gui-standalone:2026.12.07-5d3fff0"
	databaseName = "analysis.db"
)

var selectionCancelled = errors.New("결과 선택 취소")

type options struct {
	caseFile   string
	output     string
	searchRoot string
	analyzer   string
	port       int
	dryRun     bool
}

func main() {
	if err := run(os.Args[1:]); err != nil {
		if errors.Is(err, flag.ErrHelp) || errors.Is(err, selectionCancelled) {
			return
		}
		fmt.Fprintln(os.Stderr, err)
		var exitError *exec.ExitError
		if errors.As(err, &exitError) && exitError.ExitCode() > 0 {
			os.Exit(exitError.ExitCode())
		}
		os.Exit(1)
	}
}

func run(args []string) error {
	var opts options
	flags := flag.NewFlagSet("kkudrok-dashboard-launcher", flag.ContinueOnError)
	flags.StringVar(&opts.caseFile, "case", "", "KKrow로 분석한 뒤 열 case.json")
	flags.StringVar(&opts.output, "out", "", "분석을 저장할 폴더 또는 기존 결과 경로")
	flags.StringVar(&opts.output, "o", "", "out과 동일")
	flags.StringVar(&opts.searchRoot, "search-root", "", "여러 분석 결과가 들어 있는 상위 폴더")
	flags.StringVar(&opts.analyzer, "rrudrok", "rrudrok", "현재 PC의 KKrow 실행 파일")
	flags.IntVar(&opts.port, "port", 8765, "같은 PC의 브라우저에서 열 포트")
	flags.BoolVar(&opts.dryRun, "dry-run", false, "분석과 Docker 실행 명령 확인")
	if err := flags.Parse(args); err != nil {
		return err
	}
	if flags.NArg() != 0 {
		return fmt.Errorf("폴더 경로는 -o 또는 --search-root로 지정하세요")
	}
	if opts.port < 1 || opts.port > 65535 {
		return fmt.Errorf("포트는 1부터 65535까지 지정할 수 있습니다")
	}
	if opts.searchRoot != "" && (opts.caseFile != "" || opts.output != "") {
		return fmt.Errorf("--search-root를 쓰면 그 폴더에서 기존 결과를 선택합니다")
	}

	directory, err := prepareCase(opts)
	if err != nil {
		return err
	}

	fmt.Fprintf(os.Stderr, "분석 결과 폴더 %s\n대시보드 주소 http://127.0.0.1:%d/\n", directory, opts.port)
	return execute("docker", dockerArguments(directory, opts.port), opts.dryRun)
}

func prepareCase(opts options) (string, error) {
	if opts.caseFile == "" {
		if opts.searchRoot != "" {
			return selectResult(opts.searchRoot)
		}
		return existingResult(opts.output)
	}

	caseFile, err := absolutePath(opts.caseFile)
	if err != nil {
		return "", err
	}
	if info, err := os.Stat(caseFile); err != nil || !info.Mode().IsRegular() {
		return "", fmt.Errorf("입력 파일을 찾을 수 없습니다 (%s)", caseFile)
	}
	output := opts.output
	if output == "" {
		output = "result"
	}
	output, err = absolutePath(output)
	if err != nil {
		return "", err
	}
	if err := execute(opts.analyzer, []string{"analyze", "--case", caseFile, "-o", output}, opts.dryRun); err != nil {
		return "", err
	}
	if opts.dryRun {
		return output, nil
	}
	return requireResult(output)
}

func existingResult(explicit string) (string, error) {
	if explicit != "" {
		return requireResult(explicit)
	}
	if configured := os.Getenv("RRUDROK_OUT"); configured != "" {
		return requireResult(configured)
	}

	const contextFile = ".rrudrok.json"
	context, err := os.ReadFile(contextFile)
	if err == nil {
		var saved struct {
			Version int    `json:"version"`
			Output  string `json:"out"`
		}
		if err := json.Unmarshal(context, &saved); err != nil || saved.Version != 1 || saved.Output == "" {
			return "", fmt.Errorf(".rrudrok.json에 저장된 결과 경로를 읽을 수 없습니다")
		}
		return requireResult(saved.Output)
	}
	if !errors.Is(err, os.ErrNotExist) {
		return "", fmt.Errorf(".rrudrok.json 읽기 실패 (%w)", err)
	}

	for _, directory := range []string{".", "result"} {
		if isFile(filepath.Join(directory, databaseName)) {
			return requireResult(directory)
		}
	}
	return "", fmt.Errorf("analysis.db를 찾지 못했습니다. 분석을 실행한 폴더에서 열거나 --search-root로 결과가 모인 폴더를 지정하세요")
}

func requireResult(rawPath string) (string, error) {
	directory, err := absolutePath(rawPath)
	if err != nil {
		return "", err
	}
	if filepath.Base(directory) == databaseName && isFile(directory) {
		directory = filepath.Dir(directory)
	}
	if !isFile(filepath.Join(directory, databaseName)) {
		return "", fmt.Errorf("결과 폴더에 analysis.db가 없습니다 (%s)", directory)
	}
	return directory, nil
}

func selectResult(rawRoot string) (string, error) {
	root, err := absolutePath(rawRoot)
	if err != nil {
		return "", err
	}
	root, err = filepath.EvalSymlinks(root)
	if err != nil {
		return "", fmt.Errorf("결과 상위 폴더 확인 실패 (%w)", err)
	}
	if info, err := os.Stat(root); err != nil || !info.IsDir() {
		return "", fmt.Errorf("결과 상위 폴더를 지정하세요 (%s)", root)
	}
	var candidates []string
	err = filepath.WalkDir(root, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.Name() == databaseName && entry.Type().IsRegular() {
			candidates = append(candidates, filepath.Dir(path))
		}
		return nil
	})
	if err != nil {
		return "", fmt.Errorf("결과 폴더 검색 실패 (%w)", err)
	}
	switch len(candidates) {
	case 0:
		return "", fmt.Errorf("analysis.db를 찾지 못했습니다 (%s)", root)
	case 1:
		return requireResult(candidates[0])
	}

	fmt.Fprintln(os.Stderr, "열 분석 결과를 선택하세요.")
	for i, candidate := range candidates {
		relative, err := filepath.Rel(root, candidate)
		if err != nil {
			return "", err
		}
		fmt.Fprintf(os.Stderr, "%2d. %s\n", i+1, relative)
	}
	input := bufio.NewReader(os.Stdin)
	for {
		fmt.Fprint(os.Stderr, "번호 입력 (Enter로 취소) ")
		line, err := input.ReadString('\n')
		if err != nil && !errors.Is(err, io.EOF) {
			return "", err
		}
		line = strings.TrimSpace(line)
		if line == "" {
			return "", selectionCancelled
		}
		if choice, err := strconv.Atoi(line); err == nil && choice >= 1 && choice <= len(candidates) {
			return requireResult(candidates[choice-1])
		}
		fmt.Fprintln(os.Stderr, "목록에 있는 번호를 입력하세요.")
	}
}

func isFile(path string) bool {
	info, err := os.Stat(path)
	return err == nil && info.Mode().IsRegular()
}

func absolutePath(path string) (string, error) {
	inWSL := runtime.GOOS == "linux" && os.Getenv("WSL_DISTRO_NAME") != ""
	if runtime.GOOS == "windows" || inWSL {
		if strings.HasPrefix(path, "\\\\?\\UNC\\") {
			path = "\\\\" + strings.TrimPrefix(path, "\\\\?\\UNC\\")
		} else {
			path = strings.TrimPrefix(path, "\\\\?\\")
		}
	}
	if inWSL && ((len(path) >= 3 && path[1] == ':' && (path[2] == '\\' || path[2] == '/')) ||
		strings.HasPrefix(path, "\\\\")) {
		converted, err := exec.Command("wslpath", "-a", "-u", strings.ReplaceAll(path, "\\", "/")).Output()
		if err != nil {
			return "", fmt.Errorf("WSL 경로 변환 실패 (%s, %w)", path, err)
		}
		path = strings.TrimRight(string(converted), "\r\n")
	}
	return filepath.Abs(path)
}

func dockerArguments(directory string, port int) []string {
	source := "source=" + directory
	if strings.ContainsAny(source, ",\"\r\n") {
		source = "\"" + strings.ReplaceAll(source, "\"", "\"\"") + "\""
	}
	return []string{
		"run", "--rm", "--init",
		"--publish", fmt.Sprintf("127.0.0.1:%d:8765", port),
		"--mount", "type=bind," + source + ",target=/case,readonly",
		image,
	}
}

func execute(name string, args []string, dryRun bool) error {
	if dryRun {
		return json.NewEncoder(os.Stdout).Encode(append([]string{name}, args...))
	}
	command := exec.Command(name, args...)
	command.Stdin, command.Stdout, command.Stderr = os.Stdin, os.Stdout, os.Stderr
	if err := command.Run(); err != nil {
		return fmt.Errorf("%s 실행 실패 (%w)", name, err)
	}
	return nil
}
